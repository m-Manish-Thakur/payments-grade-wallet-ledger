import { Queryable } from "../../db/pool";

export type TransferType = "topup" | "peer" | "withdrawal" | "fee" | "reversal";
export type TransferStatus = "posted" | "held" | "reversed" | "cancelled" | "failed";

export interface TransferRow {
  id: string;
  type: TransferType;
  status: TransferStatus;
  amount: string;
  currency: string;
  from_account_id: string | null;
  to_account_id: string | null;
  reversal_of_transfer_id: string | null;
  created_by_user_id: string | null;
  note: string | null;
  flagged: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface LedgerEntryRow {
  id: string;
  transfer_id: string;
  account_id: string;
  direction: "debit" | "credit";
  amount: string;
  created_at: Date;
}

export interface AuditRow {
  id: string;
  transfer_id: string;
  from_status: string | null;
  to_status: string;
  changed_by: string;
  reason: string | null;
  created_at: Date;
}

const TRANSFER_COLUMNS = `id, type, status, amount, currency, from_account_id, to_account_id,
  reversal_of_transfer_id, created_by_user_id, note, flagged, created_at, updated_at`;
const ENTRY_COLUMNS = "id, transfer_id, account_id, direction, amount, created_at";

export interface NewTransfer {
  type: TransferType;
  status: TransferStatus;
  amount: string;
  fromAccountId: string;
  toAccountId: string;
  reversalOfTransferId?: string | null;
  createdByUserId?: string | null;
  note?: string | null;
  flagged?: boolean;
}

export async function insertTransfer(db: Queryable, t: NewTransfer): Promise<TransferRow> {
  const { rows } = await db.query<TransferRow>(
    `INSERT INTO transfers
       (type, status, amount, from_account_id, to_account_id,
        reversal_of_transfer_id, created_by_user_id, note, flagged)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING ${TRANSFER_COLUMNS}`,
    [
      t.type,
      t.status,
      t.amount,
      t.fromAccountId,
      t.toAccountId,
      t.reversalOfTransferId ?? null,
      t.createdByUserId ?? null,
      t.note ?? null,
      t.flagged ?? false,
    ],
  );
  return rows[0];
}

export interface NewEntry {
  transferId: string;
  accountId: string;
  direction: "debit" | "credit";
  amount: string;
}

export async function insertLedgerEntries(db: Queryable, entries: NewEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const params: string[] = [];
  const tuples: string[] = [];
  entries.forEach((entry, i) => {
    const base = i * 4;
    tuples.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4})`);
    params.push(entry.transferId, entry.accountId, entry.direction, entry.amount);
  });
  await db.query(
    `INSERT INTO ledger_entries (transfer_id, account_id, direction, amount)
     VALUES ${tuples.join(", ")}`,
    params,
  );
}

export async function insertAudit(
  db: Queryable,
  params: {
    transferId: string;
    fromStatus: string | null;
    toStatus: string;
    changedBy: string;
    reason?: string | null;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO transfer_audit_log (transfer_id, from_status, to_status, changed_by, reason)
     VALUES ($1, $2, $3, $4, $5)`,
    [params.transferId, params.fromStatus, params.toStatus, params.changedBy, params.reason ?? null],
  );
}

export async function getTransferById(db: Queryable, id: string): Promise<TransferRow | null> {
  const { rows } = await db.query<TransferRow>(
    `SELECT ${TRANSFER_COLUMNS} FROM transfers WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function lockTransferForUpdate(
  db: Queryable,
  id: string,
): Promise<TransferRow | null> {
  const { rows } = await db.query<TransferRow>(
    `SELECT ${TRANSFER_COLUMNS} FROM transfers WHERE id = $1 FOR UPDATE`,
    [id],
  );
  return rows[0] ?? null;
}

export async function updateTransferStatus(
  db: Queryable,
  id: string,
  status: TransferStatus,
): Promise<void> {
  await db.query(`UPDATE transfers SET status = $2, updated_at = now() WHERE id = $1`, [id, status]);
}

export async function getLedgerEntriesByTransfer(
  db: Queryable,
  transferId: string,
): Promise<LedgerEntryRow[]> {
  const { rows } = await db.query<LedgerEntryRow>(
    `SELECT ${ENTRY_COLUMNS} FROM ledger_entries WHERE transfer_id = $1 ORDER BY id ASC`,
    [transferId],
  );
  return rows;
}

export async function getAuditByTransfer(db: Queryable, transferId: string): Promise<AuditRow[]> {
  const { rows } = await db.query<AuditRow>(
    `SELECT id, transfer_id, from_status, to_status, changed_by, reason, created_at
       FROM transfer_audit_log
      WHERE transfer_id = $1
      ORDER BY created_at ASC, id ASC`,
    [transferId],
  );
  return rows;
}
