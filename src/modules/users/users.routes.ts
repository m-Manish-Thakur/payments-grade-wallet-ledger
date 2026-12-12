import { Router } from "express";
import { z } from "zod";
import { pool } from "../../db/pool";
import { asyncHandler } from "../../lib/asyncHandler";
import { Errors, errorCodes, isPgError } from "../../lib/errors";
import { bigintIdSchema } from "../../lib/schemas";
import { serializeAccount, serializeUser } from "../../lib/serializers";
import { parseOrThrow } from "../../lib/validate";
import { requireIdempotencyKey } from "../../http/middleware/idempotencyKey";
import { runIdempotent } from "../idempotency/idempotency.service";
import { insertWallet } from "../wallets/wallets.repo";
import { getUserById, insertUser } from "./users.repo";

const router = Router();

const createUserSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320),
  phone: z.string().trim().min(5).max(32),
  kycStatus: z.enum(["pending", "verified", "rejected"]).optional(),
});

router.post(
  "/",
  requireIdempotencyKey,
  asyncHandler(async (req, res) => {
    const body = parseOrThrow(createUserSchema, req.body);

    const result = await runIdempotent({
      scope: "signup",
      userId: null,
      key: req.idempotencyKey!,
      body: req.body,
      handler: async (client) => {
        try {
          const user = await insertUser(client, body);
          return { statusCode: 201, body: serializeUser(user) };
        } catch (err) {
          if (isPgError(err) && err.code === "23505") {
            throw Errors.conflict(errorCodes.CONFLICT, "email or phone is already registered");
          }
          throw err;
        }
      },
    });

    res.status(result.statusCode).json(result.body);
  }),
);

const userIdParams = z.object({ id: bigintIdSchema });

const openWalletSchema = z.object({
  name: z.string().trim().min(1).max(100).default("main"),
});

router.post(
  "/:id/wallets",
  requireIdempotencyKey,
  asyncHandler(async (req, res) => {
    const { id: userId } = parseOrThrow(userIdParams, req.params);
    const body = parseOrThrow(openWalletSchema, req.body);

    const user = await getUserById(pool, userId);
    if (!user) {
      throw Errors.notFound(errorCodes.USER_NOT_FOUND, `User ${userId} not found`);
    }

    const result = await runIdempotent({
      scope: `user:${userId}`,
      userId,
      key: req.idempotencyKey!,
      body: req.body,
      handler: async (client) => {
        const wallet = await insertWallet(client, { userId, name: body.name });
        return { statusCode: 201, body: serializeAccount(wallet) };
      },
    });

    res.status(result.statusCode).json(result.body);
  }),
);

export default router;
