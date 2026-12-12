/**
 * Seed script: 1,000 users, 2,000 wallets, 100,000 transfers.
 *
 * Usage:
 *   npm run migrate
 *   npm run seed -- --reset                     # from the host (tsx)
 *   node dist/scripts/seed.js --reset           # inside the runtime image
 *
 * Without --reset the script refuses to run if users already exist.
 * It inserts directly via SQL (bypassing the API) for speed, then rewrites
 * every stored balance from the ledger so stored and computed agree.
 */
import { Client } from "pg";
import { env } from "../config/env";

const USER_COUNT = 1000;
const TOPUP_TRANSFERS = 2000;
const PEER_TRANSFERS = 98_000;
const INITIAL_TOPUP_PAISE = 1_000_000n; // INR 10,000.00 per wallet

const REFERENCE_SQL = `
INSERT INTO accounts (kind, owner_user_id, name, balance) VALUES
  ('cash_in', NULL, 'cash-in', 0),
  ('cash_out', NULL, 'cash-out', 0),
  ('fee_revenue', NULL, 'fee-revenue', 0)
ON CONFLICT DO NOTHING;

INSERT INTO job_locks (job_name)
VALUES ('reconciliation'), ('risk_explain')
ON CONFLICT DO NOTHING;

INSERT INTO risk_rules
  (code, name, description, enabled, action, threshold_amount, threshold_count, window_minutes)
VALUES
  ('LARGE_AMOUNT', 'Large amount', 'Hold transfers at or above threshold.', true, 'hold', 10000000, NULL, NULL),
  ('HIGH_VELOCITY', 'High velocity', 'Flag users with too many transfers in a window.', true, 'flag', NULL, 10, 10)
ON CONFLICT (code) DO NOTHING;
`;

async function main(): Promise<void> {
  const reset = process.argv.includes("--reset");
  const client = new Client({ connectionString: env.DATABASE_URL, application_name: "wallet-seed" });
  await client.connect();

  try {
    const existing = await client.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM users");
    if (existing.rows[0].count > 0) {
      if (!reset) {
        throw new Error("users already exist; re-run with --reset to wipe and reseed");
      }
      console.log("resetting data...");
      await client.query(
        `TRUNCATE TABLE
           ledger_entries, transfer_audit_log, risk_flags,
           reconciliation_issues, reconciliation_runs, idempotency_keys,
           transfers, accounts, users, risk_rules, job_locks
         RESTART IDENTITY CASCADE`,
      );
    }

    await client.query(REFERENCE_SQL);

    console.log(`inserting ${USER_COUNT} users...`);
    await client.query(
      `INSERT INTO users (name, email, phone, kyc_status)
       SELECT
         'User ' || g,
         'user' || g || '@example.com',
         '9' || lpad(g::text, 9, '0'),
         (ARRAY['pending', 'verified', 'rejected'])[1 + (g % 3)]
       FROM generate_series(1, $1) AS g`,
      [USER_COUNT],
    );

    console.log("inserting wallets...");
    await client.query(
      `INSERT INTO accounts (kind, owner_user_id, name)
       SELECT 'user_wallet', u.id, CASE WHEN w = 1 THEN 'main' ELSE 'savings' END
       FROM users u
       CROSS JOIN generate_series(1, 2) AS w`,
    );

    console.log(`inserting ${TOPUP_TRANSFERS} top-up transfers...`);
    await client.query(
      `WITH wallets AS (
         SELECT id, owner_user_id FROM accounts WHERE kind = 'user_wallet'
       ),
       ins AS (
         INSERT INTO transfers
           (type, status, amount, from_account_id, to_account_id, created_by_user_id, created_at)
         SELECT 'topup', 'posted', $1,
                (SELECT id FROM accounts WHERE kind = 'cash_in'),
                w.id, w.owner_user_id,
                now() - (random() * interval '90 days')
           FROM wallets w
         RETURNING id, from_account_id, to_account_id, amount, created_at
       )
       INSERT INTO ledger_entries (transfer_id, account_id, direction, amount, created_at)
       SELECT id, from_account_id, 'debit', amount, created_at FROM ins
       UNION ALL
       SELECT id, to_account_id, 'credit', amount, created_at FROM ins`,
      [INITIAL_TOPUP_PAISE.toString()],
    );

    console.log(`inserting ${PEER_TRANSFERS} peer transfers...`);
    await client.query(
      `CREATE TEMP TABLE seed_wallets AS
         SELECT id, owner_user_id, ROW_NUMBER() OVER (ORDER BY id) AS idx
           FROM accounts WHERE kind = 'user_wallet'`,
    );
    const walletCount = Number(
      (await client.query<{ count: string }>("SELECT COUNT(*)::text AS count FROM seed_wallets")).rows[0]
        .count,
    );

    await client.query(
      `WITH plan AS (
         SELECT g,
                f.id AS from_id,
                f.owner_user_id AS from_owner,
                t.id AS to_id,
                (100 + (g % 500))::bigint AS amount,
                now() - (random() * interval '90 days') AS created_at
           FROM generate_series(1, $1) AS g
           JOIN seed_wallets f ON f.idx = ((g % $2) + 1)
           JOIN seed_wallets t ON t.idx = (((g + 7) % $2) + 1)
       ),
       ins AS (
         INSERT INTO transfers
           (type, status, amount, from_account_id, to_account_id, created_by_user_id, created_at)
         SELECT 'peer', 'posted', amount, from_id, to_id, from_owner, created_at
           FROM plan
         RETURNING id, from_account_id, to_account_id, amount, created_at
       )
       INSERT INTO ledger_entries (transfer_id, account_id, direction, amount, created_at)
       SELECT id, from_account_id, 'debit', amount, created_at FROM ins
       UNION ALL
       SELECT id, to_account_id, 'credit', amount, created_at FROM ins`,
      [PEER_TRANSFERS, walletCount],
    );

    console.log("recomputing stored balances from the ledger...");
    await client.query(
      `UPDATE accounts a
          SET balance = COALESCE((
                SELECT SUM(CASE WHEN e.direction = 'credit' THEN e.amount ELSE -e.amount END)
                  FROM ledger_entries e
                 WHERE e.account_id = a.id
              ), 0)`,
    );

    const summary = await client.query<{
      users: number;
      wallets: number;
      transfers: number;
      entries: number;
      net: string;
    }>(
      `SELECT
         (SELECT COUNT(*)::int FROM users) AS users,
         (SELECT COUNT(*)::int FROM accounts WHERE kind = 'user_wallet') AS wallets,
         (SELECT COUNT(*)::int FROM transfers) AS transfers,
         (SELECT COUNT(*)::int FROM ledger_entries) AS entries,
         (SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount ELSE -amount END), 0)::text
            FROM ledger_entries) AS net`,
    );
    console.log("seed complete:", summary.rows[0]);
  } catch (err) {
    console.error("seed failed:", (err as Error).message);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

void main();
