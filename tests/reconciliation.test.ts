import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "../src/db/pool";
import { closeDb, initDb, resetDb, setRiskEnabled } from "./db";
import { api, createUserWithWallet, idem, peer, topup } from "./helpers";

beforeAll(initDb);
afterAll(closeDb);
beforeEach(async () => {
  await resetDb();
  await setRiskEnabled(false);
});

interface RunReport {
  run: {
    id: string;
    status: string;
    checksTotal: number;
    checksPassed: number;
    issuesFound: number;
  };
  issues: Array<{ check: string; entityType: string; entityId: string | null }>;
}

async function runReconciliation(): Promise<RunReport> {
  const start = await api
    .post("/admin/reconciliation/run")
    .set("Idempotency-Key", idem())
    .send({});
  expect(start.status).toBe(202);
  const runId: string = start.body.runId;

  for (let i = 0; i < 200; i += 1) {
    const res = await api.get(`/admin/reconciliation/runs/${runId}`);
    expect(res.status).toBe(200);
    if (res.body.run.status !== "running") return res.body as RunReport;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("reconciliation run did not finish in time");
}

describe("nightly reconciliation", () => {
  it("reports a clean ledger with no issues", async () => {
    const a = await createUserWithWallet();
    const b = await createUserWithWallet();
    await topup(a.wallet.id, 100_000);
    await peer(a.wallet.id, b.wallet.id, 1500);
    await peer(a.wallet.id, b.wallet.id, 2500);

    const report = await runReconciliation();
    expect(report.run.status).toBe("completed");
    expect(report.run.checksTotal).toBe(5);
    expect(report.run.checksPassed).toBe(5);
    expect(report.run.issuesFound).toBe(0);
    expect(report.issues).toHaveLength(0);
  });

  it("detects a changed amount, a deleted credit and a corrupted stored balance", async () => {
    const a = await createUserWithWallet();
    const b = await createUserWithWallet();
    await topup(a.wallet.id, 100_000);
    await peer(a.wallet.id, b.wallet.id, 1500);
    await peer(a.wallet.id, b.wallet.id, 2500);

    const entries = (
      await pool.query<{
        id: string;
        transfer_id: string;
        account_id: string;
        direction: string;
      }>(
        `SELECT id::text AS id, transfer_id::text AS transfer_id,
                account_id::text AS account_id, direction
           FROM ledger_entries ORDER BY id ASC`,
      )
    ).rows;
    const debit = entries.find((e) => e.direction === "debit")!;
    const credit = entries.find((e) => e.direction === "credit")!;

    const wallet = (
      await pool.query<{ id: string }>(
        `SELECT id::text AS id FROM accounts WHERE kind = 'user_wallet' ORDER BY id ASC LIMIT 1`,
      )
    ).rows[0]!;

    // Simulate tampering by a DBA: bypass the append-only triggers, then restore.
    await pool.query("ALTER TABLE ledger_entries DISABLE TRIGGER ALL");
    await pool.query("UPDATE ledger_entries SET amount = amount + 100 WHERE id = $1", [debit.id]);
    await pool.query("DELETE FROM ledger_entries WHERE id = $1", [credit.id]);
    await pool.query("ALTER TABLE ledger_entries ENABLE TRIGGER ALL");

    await pool.query("UPDATE accounts SET balance = balance + 7 WHERE id = $1", [wallet.id]);

    const report = await runReconciliation();
    expect(report.run.status).toBe("completed");
    expect(report.run.issuesFound).toBeGreaterThan(0);

    const checks = new Set(report.issues.map((i) => i.check));
    expect(checks.has("global_balance")).toBe(true);
    expect(checks.has("transfer_balance")).toBe(true);
    expect(checks.has("stored_balance")).toBe(true);

    expect(
      report.issues.some(
        (i) => i.check === "transfer_balance" && i.entityId === credit.transfer_id,
      ),
    ).toBe(true);
    expect(
      report.issues.some((i) => i.check === "stored_balance" && i.entityId === wallet.id),
    ).toBe(true);
  });

  it("refuses a second run while the job lock is held", async () => {
    const locker = await pool.connect();
    try {
      await locker.query("BEGIN");
      await locker.query(
        "SELECT job_name FROM job_locks WHERE job_name = 'reconciliation' FOR UPDATE",
      );
      const res = await api
        .post("/admin/reconciliation/run")
        .set("Idempotency-Key", idem())
        .send({});
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("RECONCILIATION_ALREADY_RUNNING");
    } finally {
      await locker.query("ROLLBACK");
      locker.release();
    }
  });
});
