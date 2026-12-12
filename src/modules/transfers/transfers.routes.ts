import { Router } from "express";
import { z } from "zod";
import { pool } from "../../db/pool";
import { asyncHandler } from "../../lib/asyncHandler";
import { Errors, errorCodes } from "../../lib/errors";
import { bigintIdSchema, paiseAmountSchema } from "../../lib/schemas";
import {
  serializeAudit,
  serializeEntry,
  serializeTransfer,
} from "../../lib/serializers";
import { parseOrThrow } from "../../lib/validate";
import { requireIdempotencyKey } from "../../http/middleware/idempotencyKey";
import { getAccountById, getSystemAccount } from "../accounts/accounts.repo";
import { runIdempotent } from "../idempotency/idempotency.service";
import { getFlagsByTransfer } from "../risk/risk.repo";
import {
  getAuditByTransfer,
  getLedgerEntriesByTransfer,
  getTransferById,
} from "./transfers.repo";
import { executeReversal, executeTransfer } from "./transfers.service";

const router = Router();

const noteSchema = z.string().trim().max(500).optional();

async function resolveWalletOwner(walletId: string): Promise<string> {
  const wallet = await getAccountById(pool, walletId);
  if (!wallet || wallet.kind !== "user_wallet" || !wallet.owner_user_id) {
    throw Errors.notFound(errorCodes.WALLET_NOT_FOUND, `Wallet ${walletId} not found`);
  }
  return wallet.owner_user_id;
}

const topupSchema = z.object({
  walletId: bigintIdSchema,
  amount: paiseAmountSchema,
  note: noteSchema,
});

router.post(
  "/topup",
  requireIdempotencyKey,
  asyncHandler(async (req, res) => {
    const body = parseOrThrow(topupSchema, req.body);
    const ownerUserId = await resolveWalletOwner(body.walletId);

    const result = await runIdempotent({
      scope: `user:${ownerUserId}`,
      userId: ownerUserId,
      key: req.idempotencyKey!,
      body: req.body,
      handler: async (client) => {
        const cashIn = await getSystemAccount(client, "cash_in");
        return executeTransfer(client, {
          type: "topup",
          fromAccountId: cashIn.id,
          toAccountId: body.walletId,
          amount: body.amount,
          note: body.note ?? null,
          createdByUserId: ownerUserId,
          actor: `user:${ownerUserId}`,
        });
      },
    });

    res.status(result.statusCode).json(result.body);
  }),
);

const peerSchema = z.object({
  fromWalletId: bigintIdSchema,
  toWalletId: bigintIdSchema,
  amount: paiseAmountSchema,
  note: noteSchema,
});

router.post(
  "/",
  requireIdempotencyKey,
  asyncHandler(async (req, res) => {
    const body = parseOrThrow(peerSchema, req.body);
    if (body.fromWalletId === body.toWalletId) {
      throw Errors.validation("source and destination wallets must differ");
    }
    const ownerUserId = await resolveWalletOwner(body.fromWalletId);

    const result = await runIdempotent({
      scope: `user:${ownerUserId}`,
      userId: ownerUserId,
      key: req.idempotencyKey!,
      body: req.body,
      handler: async (client) => {
        const destination = await getAccountById(client, body.toWalletId);
        if (!destination || destination.kind !== "user_wallet") {
          throw Errors.notFound(
            errorCodes.WALLET_NOT_FOUND,
            `Destination wallet ${body.toWalletId} not found`,
          );
        }
        return executeTransfer(client, {
          type: "peer",
          fromAccountId: body.fromWalletId,
          toAccountId: body.toWalletId,
          amount: body.amount,
          note: body.note ?? null,
          createdByUserId: ownerUserId,
          actor: `user:${ownerUserId}`,
        });
      },
    });

    res.status(result.statusCode).json(result.body);
  }),
);

const withdrawSchema = z.object({
  walletId: bigintIdSchema,
  amount: paiseAmountSchema,
  note: noteSchema,
});

router.post(
  "/withdraw",
  requireIdempotencyKey,
  asyncHandler(async (req, res) => {
    const body = parseOrThrow(withdrawSchema, req.body);
    const ownerUserId = await resolveWalletOwner(body.walletId);

    const result = await runIdempotent({
      scope: `user:${ownerUserId}`,
      userId: ownerUserId,
      key: req.idempotencyKey!,
      body: req.body,
      handler: async (client) => {
        const cashOut = await getSystemAccount(client, "cash_out");
        return executeTransfer(client, {
          type: "withdrawal",
          fromAccountId: body.walletId,
          toAccountId: cashOut.id,
          amount: body.amount,
          note: body.note ?? null,
          createdByUserId: ownerUserId,
          actor: `user:${ownerUserId}`,
        });
      },
    });

    res.status(result.statusCode).json(result.body);
  }),
);

const transferParams = z.object({ id: bigintIdSchema });

router.post(
  "/:id/reverse",
  requireIdempotencyKey,
  asyncHandler(async (req, res) => {
    const { id } = parseOrThrow(transferParams, req.params);
    const original = await getTransferById(pool, id);
    if (!original) {
      throw Errors.notFound(errorCodes.TRANSFER_NOT_FOUND, `Transfer ${id} not found`);
    }

    const userId = original.created_by_user_id;
    const result = await runIdempotent({
      scope: userId ? `user:${userId}` : "admin",
      userId,
      key: req.idempotencyKey!,
      body: req.body,
      handler: async (client) =>
        executeReversal(client, {
          originalId: id,
          actor: userId ? `user:${userId}` : "admin",
          createdByUserId: userId,
        }),
    });

    res.status(result.statusCode).json(result.body);
  }),
);

router.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const { id } = parseOrThrow(transferParams, req.params);
    const transfer = await getTransferById(pool, id);
    if (!transfer) {
      throw Errors.notFound(errorCodes.TRANSFER_NOT_FOUND, `Transfer ${id} not found`);
    }

    const [entries, history, flags] = await Promise.all([
      getLedgerEntriesByTransfer(pool, id),
      getAuditByTransfer(pool, id),
      getFlagsByTransfer(pool, id),
    ]);

    res.status(200).json({
      transfer: serializeTransfer(transfer),
      entries: entries.map(serializeEntry),
      statusHistory: history.map(serializeAudit),
      flags: flags.map((f) => ({
        ruleCode: f.rule_code,
        action: f.action,
        decisionStatus: f.decision_status,
        llmLabel: f.llm_label,
        llmExplanation: f.llm_explanation,
      })),
    });
  }),
);

export default router;
