import { pool } from "../src/db/pool";
import { runMigrations } from "../src/db/migrate";

let migrated: Promise<unknown> | null = null;

export async function initDb(): Promise<void> {
  if (!migrated) migrated = runMigrations();
  await migrated;
}

const SEED_REFERENCE = `
INSERT INTO accounts (kind, owner_user_id, name, balance) VALUES
  ('cash_in', NULL, 'cash-in', 0),
  ('cash_out', NULL, 'cash-out', 0),
  ('fee_revenue', NULL, 'fee-revenue', 0);

INSERT INTO job_locks (job_name) VALUES ('reconciliation'), ('risk_explain');

INSERT INTO risk_rules
  (code, name, description, enabled, action, threshold_amount, threshold_count, window_minutes)
VALUES
  ('LARGE_AMOUNT', 'Large amount', 'Hold transfers at or above threshold.', true, 'hold', 10000000, NULL, NULL),
  ('HIGH_VELOCITY', 'High velocity', 'Flag users with too many transfers in a window.', true, 'flag', NULL, 10, 10);
`;

export async function resetDb(): Promise<void> {
  await pool.query(
    `TRUNCATE TABLE
       ledger_entries, transfer_audit_log, risk_flags,
       reconciliation_issues, reconciliation_runs, idempotency_keys,
       transfers, accounts, users, risk_rules, job_locks
     RESTART IDENTITY CASCADE`,
  );
  await pool.query(SEED_REFERENCE);
}

export async function setRiskEnabled(enabled: boolean): Promise<void> {
  await pool.query("UPDATE risk_rules SET enabled = $1", [enabled]);
}

export async function setLargeAmountThreshold(paise: string): Promise<void> {
  await pool.query("UPDATE risk_rules SET threshold_amount = $1 WHERE code = 'LARGE_AMOUNT'", [
    paise,
  ]);
}

export async function closeDb(): Promise<void> {
  await pool.end();
}
