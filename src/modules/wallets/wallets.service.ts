import { pool } from "../../db/pool";
import { Errors, errorCodes } from "../../lib/errors";
import { encodeCursor, StatementCursor } from "../../lib/pagination";
import { computeAccountBalance, getAccountById } from "../accounts/accounts.repo";
import { selectStatementPage } from "./wallets.repo";

export async function getWalletBalance(accountId: string) {
  const account = await getAccountById(pool, accountId);
  if (!account) {
    throw Errors.notFound(errorCodes.WALLET_NOT_FOUND, `Wallet ${accountId} not found`);
  }
  const ledgerBalance = await computeAccountBalance(pool, accountId);
  return {
    walletId: account.id,
    kind: account.kind,
    currency: account.currency,
    balance: account.balance,
    ledgerBalance,
    asOf: new Date().toISOString(),
  };
}

export async function getWalletStatement(
  accountId: string,
  params: { limit: number; offset: number; cursor: StatementCursor | null },
) {
  const account = await getAccountById(pool, accountId);
  if (!account) {
    throw Errors.notFound(errorCodes.WALLET_NOT_FOUND, `Wallet ${accountId} not found`);
  }

  const rows = await selectStatementPage(pool, {
    accountId,
    limit: params.limit,
    offset: params.offset,
    cursor: params.cursor,
  });

  const items = rows.map((row) => ({
    id: row.id,
    transferId: row.transfer_id,
    direction: row.direction,
    amount: row.amount,
    createdAt: row.created_at,
    note: row.note,
    flagged: row.flagged,
    transfer: {
      id: row.transfer_id,
      type: row.transfer_type,
      status: row.transfer_status,
      amount: row.transfer_amount,
    },
  }));

  const last = rows[rows.length - 1];
  const nextCursor =
    rows.length === params.limit && last ? encodeCursor(last.created_at, last.id) : null;

  return {
    walletId: account.id,
    currency: account.currency,
    pagination: {
      limit: params.limit,
      offset: params.offset,
      mode: params.cursor ? "cursor" : "offset",
      nextCursor,
    },
    items,
  };
}
