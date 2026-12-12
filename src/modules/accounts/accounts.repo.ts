import { Queryable } from "../../db/pool";

export type AccountKind = "user_wallet" | "cash_in" | "cash_out" | "fee_revenue";

export interface AccountRow {
  id: string;
  kind: AccountKind;
  owner_user_id: string | null;
  name: string;
  currency: string;
  balance: string;
  status: "active" | "frozen" | "closed";
}

const ACCOUNT_COLUMNS = "id, kind, owner_user_id, name, currency, balance, status";

export async function getAccountById(db: Queryable, id: string): Promise<AccountRow | null> {
  const { rows } = await db.query<AccountRow>(
    `SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function getWalletOwnedBy(
  db: Queryable,
  accountId: string,
  userId: string,
): Promise<AccountRow | null> {
  const { rows } = await db.query<AccountRow>(
    `SELECT ${ACCOUNT_COLUMNS}
       FROM accounts
      WHERE id = $1 AND kind = 'user_wallet' AND owner_user_id = $2`,
    [accountId, userId],
  );
  return rows[0] ?? null;
}

export async function getSystemAccount(db: Queryable, kind: AccountKind): Promise<AccountRow> {
  const { rows } = await db.query<AccountRow>(
    `SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE kind = $1`,
    [kind],
  );
  const account = rows[0];
  if (!account) throw new Error(`system account '${kind}' is missing; run migrations`);
  return account;
}

/**
 * Locks the requested account rows with SELECT ... FOR UPDATE in ascending id
 * order. Consistent ordering is what prevents deadlocks between two transfers
 * that touch the same accounts in opposite directions.
 */
export async function lockAccountsAscending(
  db: Queryable,
  ids: string[],
): Promise<AccountRow[]> {
  const uniqueSorted = [...new Set(ids)].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));
  const { rows } = await db.query<AccountRow>(
    `SELECT ${ACCOUNT_COLUMNS}
       FROM accounts
      WHERE id = ANY($1::bigint[])
      ORDER BY id ASC
      FOR UPDATE`,
    [uniqueSorted],
  );
  return rows;
}

/** Applies a signed paise delta to an already-locked account. */
export async function adjustAccountBalance(
  db: Queryable,
  accountId: string,
  signedDelta: string,
): Promise<void> {
  await db.query(
    `UPDATE accounts
        SET balance = balance + $2::bigint,
            updated_at = now()
      WHERE id = $1`,
    [accountId, signedDelta],
  );
}

export async function computeAccountBalance(db: Queryable, accountId: string): Promise<string> {
  const { rows } = await db.query<{ balance: string }>(
    `SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount ELSE -amount END), 0)::bigint AS balance
       FROM ledger_entries
      WHERE account_id = $1`,
    [accountId],
  );
  return rows[0]?.balance ?? "0";
}
