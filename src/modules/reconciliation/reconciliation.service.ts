import { PoolClient } from "pg";
import { pool } from "../../db/pool";
import { withTransaction } from "../../db/transaction";
import { acquireJobLock, releaseJobLock } from "../../lib/jobLock";
import { logger } from "../../lib/logger";

export const RECONCILIATION_JOB = "reconciliation";

export type TriggeredBy = "cron" | "manual";

interface Issue {
  check: string;
  entityType: string;
  entityId: string | null;
  expected: string | null;
  actual: string | null;
  details?: unknown;
}

export interface ReconciliationRunRow {
  id: string;
  triggered_by: TriggeredBy;
  status: "running" | "completed" | "failed";
  started_at: Date;
  finished_at: Date | null;
  checks_total: number;
  checks_passed: number;
  issues_found: number;
  error: string | null;
}

export interface ReconciliationIssueRow {
  id: string;
  run_id: string;
  check_name: string;
  entity_type: string;
  entity_id: string | null;
  expected: string | null;
  actual: string | null;
  details: unknown;
  created_at: Date;
}

/**
 * Starts a reconciliation run. Returns the run id immediately and processes the
 * checks asynchronously (POST /admin/reconciliation/run responds 202).
 * Returns null when another run holds the lock.
 */
export async function startReconciliation(
  triggeredBy: TriggeredBy,
  lockedBy: string,
): Promise<string | null> {
  const lock = await acquireJobLock(RECONCILIATION_JOB);
  if (!lock) return null;

  let runId: string;
  try {
    // Committed immediately so GET /runs/{id} can observe status 'running'.
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO reconciliation_runs (triggered_by, status)
            VALUES ($1, 'running')
         RETURNING id`,
      [triggeredBy],
    );
    runId = rows[0].id;
  } catch (err) {
    await releaseJobLock(lock, RECONCILIATION_JOB, lockedBy).catch(() => undefined);
    throw err;
  }

  void executeRun(runId)
    .catch((err) => logger.error({ err, runId }, "reconciliation run failed"))
    .finally(() => releaseJobLock(lock, RECONCILIATION_JOB, lockedBy).catch(() => undefined));

  return runId;
}

async function executeRun(runId: string): Promise<void> {
  try {
    const { issues, passed } = await withTransaction(async (client) => {
      const found: Issue[] = [];
      let checksPassed = 0;

      const checks: Array<() => Promise<Issue[]>> = [
        () => checkGlobalBalance(client),
        () => checkTransferBalances(client),
        () => checkStoredBalances(client),
        () => checkOverdrafts(client),
        () => checkOrphans(client),
      ];

      for (const check of checks) {
        const result = await check();
        if (result.length === 0) checksPassed += 1;
        found.push(...result);
      }

      if (found.length > 0) {
        await insertIssues(client, runId, found);
      }
      return { issues: found, passed: checksPassed };
    }, "REPEATABLE READ");

    await pool.query(
      `UPDATE reconciliation_runs
          SET status = 'completed',
              finished_at = now(),
              checks_total = 5,
              checks_passed = $2,
              issues_found = $3
        WHERE id = $1`,
      [runId, passed, issues.length],
    );
  } catch (err) {
    await pool.query(
      `UPDATE reconciliation_runs
          SET status = 'failed', finished_at = now(), error = $2
        WHERE id = $1`,
      [runId, (err as Error).message],
    ).catch(() => undefined);
    throw err;
  }
}

const NET_SQL = "SUM(CASE WHEN direction = 'credit' THEN amount ELSE -amount END)";

async function checkGlobalBalance(client: PoolClient): Promise<Issue[]> {
  const { rows } = await client.query<{ net: string }>(
    `SELECT COALESCE(${NET_SQL}, 0)::text AS net FROM ledger_entries`,
  );
  if (rows[0]?.net === "0") return [];
  return [
    {
      check: "global_balance",
      entityType: "ledger",
      entityId: null,
      expected: "0",
      actual: rows[0]?.net ?? null,
    },
  ];
}

async function checkTransferBalances(client: PoolClient): Promise<Issue[]> {
  const { rows } = await client.query<{ transfer_id: string; net: string }>(
    `SELECT transfer_id::text AS transfer_id, ${NET_SQL}::text AS net
       FROM ledger_entries
      GROUP BY transfer_id
     HAVING ${NET_SQL} <> 0`,
  );
  return rows.map((row) => ({
    check: "transfer_balance",
    entityType: "transfer",
    entityId: row.transfer_id,
    expected: "0",
    actual: row.net,
  }));
}

async function checkStoredBalances(client: PoolClient): Promise<Issue[]> {
  const { rows } = await client.query<{ id: string; stored: string; computed: string }>(
    `SELECT a.id::text AS id,
            a.balance::text AS stored,
            COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount ELSE -e.amount END), 0)::text AS computed
       FROM accounts a
       LEFT JOIN ledger_entries e ON e.account_id = a.id
      GROUP BY a.id, a.balance
     HAVING a.balance <> COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount ELSE -e.amount END), 0)`,
  );
  return rows.map((row) => ({
    check: "stored_balance",
    entityType: "account",
    entityId: row.id,
    expected: row.computed,
    actual: row.stored,
  }));
}

async function checkOverdrafts(client: PoolClient): Promise<Issue[]> {
  const { rows } = await client.query<{ id: string; computed: string }>(
    `SELECT a.id::text AS id,
            COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount ELSE -e.amount END), 0)::text AS computed
       FROM accounts a
       LEFT JOIN ledger_entries e ON e.account_id = a.id
      WHERE a.kind = 'user_wallet'
      GROUP BY a.id
     HAVING COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount ELSE -e.amount END), 0) < 0`,
  );
  return rows.map((row) => ({
    check: "overdraft",
    entityType: "account",
    entityId: row.id,
    expected: ">=0",
    actual: row.computed,
  }));
}

async function checkOrphans(client: PoolClient): Promise<Issue[]> {
  const issues: Issue[] = [];

  const missingEntries = await client.query<{ id: string }>(
    `SELECT t.id::text AS id
       FROM transfers t
      WHERE t.status IN ('posted', 'reversed')
        AND NOT EXISTS (SELECT 1 FROM ledger_entries e WHERE e.transfer_id = t.id)`,
  );
  for (const row of missingEntries.rows) {
    issues.push({
      check: "orphan",
      entityType: "transfer",
      entityId: row.id,
      expected: "has_entries",
      actual: "no_entries",
    });
  }

  const unexpectedEntries = await client.query<{ id: string }>(
    `SELECT DISTINCT t.id::text AS id
       FROM transfers t
       JOIN ledger_entries e ON e.transfer_id = t.id
      WHERE t.status IN ('held', 'cancelled', 'failed')`,
  );
  for (const row of unexpectedEntries.rows) {
    issues.push({
      check: "orphan",
      entityType: "transfer",
      entityId: row.id,
      expected: "no_entries",
      actual: "has_entries",
    });
  }

  const entriesWithoutTransfer = await client.query<{ id: string }>(
    `SELECT e.id::text AS id
       FROM ledger_entries e
       LEFT JOIN transfers t ON t.id = e.transfer_id
      WHERE t.id IS NULL`,
  );
  for (const row of entriesWithoutTransfer.rows) {
    issues.push({
      check: "orphan",
      entityType: "ledger_entry",
      entityId: row.id,
      expected: "has_transfer",
      actual: "no_transfer",
    });
  }

  return issues;
}

async function insertIssues(client: PoolClient, runId: string, issues: Issue[]): Promise<void> {
  const params: Array<string | null> = [];
  const tuples: string[] = [];
  issues.forEach((issue, i) => {
    const base = i * 7;
    tuples.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::jsonb)`,
    );
    params.push(
      runId,
      issue.check,
      issue.entityType,
      issue.entityId,
      issue.expected,
      issue.actual,
      issue.details === undefined ? null : JSON.stringify(issue.details),
    );
  });
  await client.query(
    `INSERT INTO reconciliation_issues
       (run_id, check_name, entity_type, entity_id, expected, actual, details)
     VALUES ${tuples.join(", ")}`,
    params,
  );
}

export async function getReconciliationRun(id: string): Promise<ReconciliationRunRow | null> {
  const { rows } = await pool.query<ReconciliationRunRow>(
    `SELECT id, triggered_by, status, started_at, finished_at,
            checks_total, checks_passed, issues_found, error
       FROM reconciliation_runs WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function getReconciliationIssues(id: string): Promise<ReconciliationIssueRow[]> {
  const { rows } = await pool.query<ReconciliationIssueRow>(
    `SELECT id, run_id, check_name, entity_type, entity_id, expected, actual, details, created_at
       FROM reconciliation_issues
      WHERE run_id = $1
      ORDER BY id ASC`,
    [id],
  );
  return rows;
}
