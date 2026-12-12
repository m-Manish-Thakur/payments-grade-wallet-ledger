import { PoolClient } from "pg";
import { isPgError, Errors, errorCodes } from "../../lib/errors";
import { serializeTransfer } from "../../lib/serializers";
import { AccountRow, adjustAccountBalance, lockAccountsAscending } from "../accounts/accounts.repo";
import { insertRiskFlags } from "../risk/risk.repo";
import { evaluateRules, FiredRule } from "../risk/risk.service";
import {
  insertAudit,
  insertLedgerEntries,
  insertTransfer,
  lockTransferForUpdate,
  TransferRow,
  TransferType,
  updateTransferStatus,
} from "./transfers.repo";

export interface ExecuteTransferIntent {
  type: TransferType;
  fromAccountId: string;
  toAccountId: string;
  amount: string;
  note?: string | null;
  createdByUserId: string | null;
  actor: string;
  reversalOfTransferId?: string | null;
}

export interface ExecuteTransferResult {
  statusCode: number;
  body: unknown;
}

export function buildTransferBody(transfer: TransferRow, flagCodes: string[]) {
  return {
    ...serializeTransfer(transfer),
    held: transfer.status === "held",
    flags: flagCodes,
  };
}

function assertActive(account: AccountRow): void {
  if (account.status !== "active") {
    throw Errors.conflict(errorCodes.CONFLICT, `Account ${account.id} is ${account.status}`);
  }
}

/**
 * Posts the two balanced legs and moves the stored balances. Must be called
 * while the account rows are locked and funds have been checked.
 */
export async function postMoney(
  client: PoolClient,
  transfer: TransferRow,
  from: AccountRow,
  to: AccountRow,
): Promise<void> {
  try {
    await insertLedgerEntries(client, [
      {
        transferId: transfer.id,
        accountId: from.id,
        direction: "debit",
        amount: transfer.amount,
      },
      {
        transferId: transfer.id,
        accountId: to.id,
        direction: "credit",
        amount: transfer.amount,
      },
    ]);
    await adjustAccountBalance(client, from.id, `-${transfer.amount}`);
    await adjustAccountBalance(client, to.id, transfer.amount);
  } catch (err) {
    // Defense in depth: the DB check constraint on user_wallet balance.
    if (isPgError(err) && err.code === "23514") {
      throw Errors.insufficientFunds("Balance would go below zero");
    }
    throw err;
  }
}

/**
 * The core money path. Runs inside a caller-owned transaction.
 *
 * Read Committed + SELECT ... FOR UPDATE in ascending account id order is
 * enough: the row lock serialises concurrent writers to the same wallet, and
 * the ascending order rules out deadlocks.
 */
export async function executeTransfer(
  client: PoolClient,
  intent: ExecuteTransferIntent,
): Promise<ExecuteTransferResult> {
  const amount = BigInt(intent.amount);
  if (amount <= 0n) throw Errors.validation("amount must be a positive integer in paise");
  if (intent.fromAccountId === intent.toAccountId) {
    throw Errors.validation("source and destination accounts must differ");
  }

  const accounts = await lockAccountsAscending(client, [intent.fromAccountId, intent.toAccountId]);
  const from = accounts.find((a) => a.id === intent.fromAccountId);
  const to = accounts.find((a) => a.id === intent.toAccountId);
  if (!from) {
    throw Errors.notFound(errorCodes.WALLET_NOT_FOUND, `Source account ${intent.fromAccountId} not found`);
  }
  if (!to) {
    throw Errors.notFound(errorCodes.WALLET_NOT_FOUND, `Destination account ${intent.toAccountId} not found`);
  }
  assertActive(from);
  assertActive(to);

  if (from.kind === "user_wallet" && BigInt(from.balance) < amount) {
    throw Errors.insufficientFunds();
  }

  const fired: FiredRule[] = await evaluateRules(client, {
    userId: intent.createdByUserId,
    amount,
    fromAccountId: from.id,
    toAccountId: to.id,
  });
  const holdRules = fired.filter((f) => f.action === "hold");
  const flagRules = fired.filter((f) => f.action === "flag");
  const flagCodes = (holdRules.length ? holdRules : flagRules).map((f) => f.rule.code);

  if (holdRules.length > 0) {
    const transfer = await insertTransfer(client, {
      type: intent.type,
      status: "held",
      amount: intent.amount,
      fromAccountId: from.id,
      toAccountId: to.id,
      reversalOfTransferId: intent.reversalOfTransferId ?? null,
      createdByUserId: intent.createdByUserId,
      note: intent.note ?? null,
      flagged: false,
    });
    await insertRiskFlags(
      client,
      transfer.id,
      holdRules.map((f) => ({ ruleId: f.rule.id, ruleCode: f.rule.code, action: f.action })),
    );
    await insertAudit(client, {
      transferId: transfer.id,
      fromStatus: null,
      toStatus: "held",
      changedBy: intent.actor,
      reason: flagCodes.join(","),
    });
    return { statusCode: 202, body: buildTransferBody(transfer, flagCodes) };
  }

  const transfer = await insertTransfer(client, {
    type: intent.type,
    status: "posted",
    amount: intent.amount,
    fromAccountId: from.id,
    toAccountId: to.id,
    reversalOfTransferId: intent.reversalOfTransferId ?? null,
    createdByUserId: intent.createdByUserId,
    note: intent.note ?? null,
    flagged: flagRules.length > 0,
  });

  await postMoney(client, transfer, from, to);

  if (flagRules.length > 0) {
    await insertRiskFlags(
      client,
      transfer.id,
      flagRules.map((f) => ({ ruleId: f.rule.id, ruleCode: f.rule.code, action: f.action })),
    );
  }
  await insertAudit(client, {
    transferId: transfer.id,
    fromStatus: null,
    toStatus: "posted",
    changedBy: intent.actor,
    reason: flagRules.length > 0 ? flagCodes.join(",") : null,
  });

  return { statusCode: 201, body: buildTransferBody(transfer, flagCodes) };
}

/**
 * Creates a new reversal transfer that points at the original and moves the
 * money back. The original's entries are never touched; its status becomes
 * 'reversed'. If the counterparty already spent the money, this fails cleanly.
 */
export async function executeReversal(
  client: PoolClient,
  params: { originalId: string; actor: string; createdByUserId: string | null },
): Promise<ExecuteTransferResult> {
  const original = await lockTransferForUpdate(client, params.originalId);
  if (!original) {
    throw Errors.notFound(errorCodes.TRANSFER_NOT_FOUND, `Transfer ${params.originalId} not found`);
  }
  if (original.status !== "posted") {
    throw Errors.conflict(
      errorCodes.TRANSFER_NOT_REVERSIBLE,
      `Only posted transfers can be reversed (status is ${original.status})`,
    );
  }
  if (original.type === "reversal") {
    throw Errors.conflict(errorCodes.TRANSFER_NOT_REVERSIBLE, "A reversal cannot be reversed");
  }
  if (!original.from_account_id || !original.to_account_id) {
    throw Errors.conflict(errorCodes.TRANSFER_NOT_REVERSIBLE, "Transfer has no account pair");
  }

  const fromId = original.to_account_id;
  const toId = original.from_account_id;
  const accounts = await lockAccountsAscending(client, [fromId, toId]);
  const from = accounts.find((a) => a.id === fromId);
  const to = accounts.find((a) => a.id === toId);
  if (!from || !to) {
    throw Errors.conflict(errorCodes.TRANSFER_NOT_REVERSIBLE, "Accounts for this transfer no longer exist");
  }
  if (from.kind === "user_wallet" && BigInt(from.balance) < BigInt(original.amount)) {
    throw Errors.insufficientFunds(
      "The counterparty has already spent these funds; the transfer cannot be reversed",
    );
  }

  const reversal = await insertTransfer(client, {
    type: "reversal",
    status: "posted",
    amount: original.amount,
    fromAccountId: fromId,
    toAccountId: toId,
    reversalOfTransferId: original.id,
    createdByUserId: params.createdByUserId,
    note: `Reversal of transfer ${original.id}`,
    flagged: false,
  });

  await postMoney(client, reversal, from, to);
  await updateTransferStatus(client, original.id, "reversed");
  await insertAudit(client, {
    transferId: original.id,
    fromStatus: "posted",
    toStatus: "reversed",
    changedBy: params.actor,
    reason: `Reversed by transfer ${reversal.id}`,
  });
  await insertAudit(client, {
    transferId: reversal.id,
    fromStatus: null,
    toStatus: "posted",
    changedBy: params.actor,
    reason: `Reversal of transfer ${original.id}`,
  });

  return { statusCode: 201, body: buildTransferBody(reversal, []) };
}
