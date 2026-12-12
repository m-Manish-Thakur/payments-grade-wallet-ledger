import { Router } from "express";
import { z } from "zod";
import { pool } from "../../db/pool";
import { asyncHandler } from "../../lib/asyncHandler";
import { Errors, errorCodes } from "../../lib/errors";
import { bigintIdSchema } from "../../lib/schemas";
import { parseOrThrow } from "../../lib/validate";
import { requireIdempotencyKey } from "../../http/middleware/idempotencyKey";
import { runIdempotent } from "../idempotency/idempotency.service";
import { getUserById } from "../users/users.repo";
import { askStatement } from "./statement.service";

const router = Router();

const paramsSchema = z.object({ id: bigintIdSchema });
const bodySchema = z.object({ question: z.string().trim().min(1).max(1000) });

router.post(
  "/:id/statement/ask",
  requireIdempotencyKey,
  asyncHandler(async (req, res) => {
    const { id: userId } = parseOrThrow(paramsSchema, req.params);
    const body = parseOrThrow(bodySchema, req.body);

    const user = await getUserById(pool, userId);
    if (!user) {
      throw Errors.notFound(errorCodes.USER_NOT_FOUND, `User ${userId} not found`);
    }

    const result = await runIdempotent({
      scope: `user:${userId}`,
      userId,
      key: req.idempotencyKey!,
      body: req.body,
      handler: async () => {
        const answer = await askStatement(userId, body.question);
        return { statusCode: 200, body: answer };
      },
    });

    res.status(result.statusCode).json(result.body);
  }),
);

export default router;
