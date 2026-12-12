import { Router } from "express";
import { z } from "zod";
import { pool } from "../../db/pool";
import { asyncHandler } from "../../lib/asyncHandler";
import { bigintIdSchema } from "../../lib/schemas";
import { parseOrThrow } from "../../lib/validate";
import { requireIdempotencyKey } from "../../http/middleware/idempotencyKey";
import { runIdempotent } from "../idempotency/idempotency.service";
import { selectRiskQueue } from "./risk.repo";
import { decideHeldTransfer, RiskDecision } from "./riskDecision.service";

const router = Router();

router.get(
  "/risk/queue",
  asyncHandler(async (_req, res) => {
    const rows = await selectRiskQueue(pool, 100);
    res.status(200).json({
      items: rows.map((row) => ({
        id: row.id,
        type: row.type,
        status: row.status,
        amount: row.amount,
        currency: row.currency,
        fromAccountId: row.from_account_id,
        toAccountId: row.to_account_id,
        createdByUserId: row.created_by_user_id,
        note: row.note,
        flagged: row.flagged,
        createdAt: row.created_at,
        flags: row.flags,
      })),
    });
  }),
);

const decisionParams = z.object({ transfer_id: bigintIdSchema });
const decisionSchema = z.object({ decision: z.enum(["release", "reverse"]) });

router.post(
  "/risk/:transfer_id/decision",
  requireIdempotencyKey,
  asyncHandler(async (req, res) => {
    const { transfer_id: transferId } = parseOrThrow(decisionParams, req.params);
    const body = parseOrThrow(decisionSchema, req.body);

    const result = await runIdempotent({
      scope: "admin",
      userId: null,
      key: req.idempotencyKey!,
      body: req.body,
      handler: async (client) =>
        decideHeldTransfer(client, {
          transferId,
          decision: body.decision as RiskDecision,
          actor: "admin",
        }),
    });

    res.status(result.statusCode).json(result.body);
  }),
);

export default router;
