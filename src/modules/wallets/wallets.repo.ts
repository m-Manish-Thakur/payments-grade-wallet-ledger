import { Queryable } from "../../db/pool";
import { AccountRow } from "../accounts/accounts.repo";

const ACCOUNT_COLUMNS = "id, kind, owner_user_id, name, currency, balance, status";

export async function insertWallet(
  db: Queryable,
  params: { userId: string; name: string },
): Promise<AccountRow> {
  const { rows } = await db.query<AccountRow>(
    `INSERT INTO accounts (kind, owner_user_id, name)
          VALUES ('user_wallet', $1, $2)
       RETURNING ${ACCOUNT_COLUMNS}`,
    [params.userId, params.name],
  );
  return rows[0];
}

export async function listWalletAccountIds(db: Queryable, userId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM accounts WHERE owner_user_id = $1 AND kind = 'user_wallet' ORDER BY id ASC`,
    [userId],
  );
  return rows.map((r) => r.id);
}

export interface StatementRow {
  id: string;
  transfer_id: string;
  direction: "debit" | "credit";
  amount: string;
  created_at: Date;
  transfer_type: string;
  transfer_status: string;
  transfer_amount: string;
  note: string | null;
  flagged: boolean;
}

export async function selectStatementPage(
  db: Queryable,
  params: {
    accountId: string;
    limit: number;
    offset?: number;
    cursor?: { createdAt: string; id: string } | null;
  },
): Promise<StatementRow[]> {
  const { accountId, limit, offset = 0, cursor } = params;

  if (cursor) {
    const { rows } = await db.query<StatementRow>(
      `SELECT e.id, e.transfer_id, e.direction, e.amount, e.created_at,
              t.type AS transfer_type, t.status AS transfer_status,
              t.amount AS transfer_amount, t.note, t.flagged
         FROM ledger_entries e
         JOIN transfers t ON t.id = e.transfer_id
        WHERE e.account_id = $1
          AND (e.created_at, e.id) < ($2::timestamptz, $3::bigint)
        ORDER BY e.created_at DESC, e.id DESC
        LIMIT $4`,
      [accountId, cursor.createdAt, cursor.id, limit],
    );
    return rows;
  }

  const { rows } = await db.query<StatementRow>(
    `SELECT e.id, e.transfer_id, e.direction, e.amount, e.created_at,
            t.type AS transfer_type, t.status AS transfer_status,
            t.amount AS transfer_amount, t.note, t.flagged
       FROM ledger_entries e
       JOIN transfers t ON t.id = e.transfer_id
      WHERE e.account_id = $1
      ORDER BY e.created_at DESC, e.id DESC
      LIMIT $2 OFFSET $3`,
    [accountId, limit, offset],
  );
  return rows;
}
