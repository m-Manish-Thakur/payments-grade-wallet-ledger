import { PoolClient } from "pg";
import { Errors, errorCodes } from "../../lib/errors";
import { lockAccountsAscending } from "../accounts/accounts.repo";
import {
  insertAudit,
  lockTransferForUpdate,
  TransferRow,
  updateTransferStatus,
} from "../transfers/transfers.repo";
import { buildTransferBody, postMoney } from "../transfers/transfers.service";
import { setFlagsDecision } from "./risk.repo";

export type RiskDecision = "release" | "reverse";

export interface RiskDecisionResult {
  statusCode: number;
  body: unknown;
}

/**
 * Admin decision on a held transfer.
 *   release: post the money now (re-checking funds under a lock).
 *   reverse: void the hold; it never had entries, so no money moves.
 */
export async function decideHeldTransfer(
  client: PoolClient,
  params: { transferId: string; decision: RiskDecision; actor: string },
): Promise<RiskDecisionResult> {
  const transfer = await lockTransferForUpdate(client, params.transferId);
  if (!transfer) {
    throw Errors.notFound(errorCodes.TRANSFER_NOT_FOUND, `Transfer ${params.transferId} not found`);
  }
  if (transfer.status !== "held") {
    throw Errors.conflict(
      errorCodes.RISK_DECISION_INVALID,
      `Transfer ${params.transferId} is not held (status is ${transfer.status})`,
    );
  }

  if (params.decision === "reverse") {
    await updateTransferStatus(client, transfer.id, "cancelled");
    await setFlagsDecision(client, transfer.id, "reversed");
    await insertAudit(client, {
      transferId: transfer.id,
      fromStatus: "held",
      toStatus: "cancelled",
      changedBy: params.actor,
      reason: "Admin rejected held transfer",
    });
    return {
      statusCode: 200,
      body: buildTransferBody({ ...transfer, status: "cancelled" }, []),
    };
  }

  if (!transfer.from_account_id || !transfer.to_account_id) {
    throw Errors.conflict(
      errorCodes.RISK_DECISION_INVALID,
      "Held transfer has no account pair to release",
    );
  }

  const accounts = await lockAccountsAscending(client, [
    transfer.from_account_id,
    transfer.to_account_id,
  ]);
  const from = accounts.find((a) => a.id === transfer.from_account_id);
  const to = accounts.find((a) => a.id === transfer.to_account_id);
  if (!from || !to) {
    throw Errors.conflict(errorCodes.RISK_DECISION_INVALID, "Accounts for this transfer no longer exist");
  }
  if (from.kind === "user_wallet" && BigInt(from.balance) < BigInt(transfer.amount)) {
    throw Errors.insufficientFunds(
      "The wallet no longer has enough funds to release this held transfer",
    );
  }

  await updateTransferStatus(client, transfer.id, "posted");
  const posted: TransferRow = { ...transfer, status: "posted" };
  await postMoney(client, posted, from, to);
  await setFlagsDecision(client, transfer.id, "released");
  await insertAudit(client, {
    transferId: transfer.id,
    fromStatus: "held",
    toStatus: "posted",
    changedBy: params.actor,
    reason: "Admin released held transfer",
  });

  return { statusCode: 200, body: buildTransferBody(posted, []) };
}
