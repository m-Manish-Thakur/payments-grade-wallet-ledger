/**
 * Reproducible two-session isolation lab for docs/isolation.md.
 *
 *   npx tsx scripts/isolation.ts
 *
 * Uses the configured DATABASE_URL and scratch tables prefixed iso_.
 * Prints the commands and results for:
 *   1. READ COMMITTED  - a second read sees the committed change
 *   2. REPEATABLE READ - a second read keeps the first snapshot
 *   3. SERIALIZABLE    - one of two read-then-write txns fails (40001)
 *   4. REPEATABLE READ + JOIN - the snapshot holds across joined tables
 */
import { Client } from "pg";
import { env } from "../src/config/env";

async function connect(): Promise<Client> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  return client;
}

function log(title: string): void {
  console.log(`\n=== ${title} ===`);
}

async function resetTables(admin: Client): Promise<void> {
  await admin.query("DROP TABLE IF EXISTS iso_accounts");
  await admin.query("DROP TABLE IF EXISTS iso_users");
  await admin.query("CREATE TABLE iso_users (id int PRIMARY KEY, name text NOT NULL)");
  await admin.query(
    "CREATE TABLE iso_accounts (id int PRIMARY KEY, owner_id int NOT NULL REFERENCES iso_users(id), balance bigint NOT NULL)",
  );
  await admin.query("INSERT INTO iso_users (id, name) VALUES (1, 'Asha'), (2, 'Rahul')");
  await admin.query(
    "INSERT INTO iso_accounts (id, owner_id, balance) VALUES (1, 1, 1000), (2, 2, 0)",
  );
}

async function readBalance(client: Client): Promise<string> {
  const { rows } = await client.query<{ balance: string }>(
    "SELECT balance::text AS balance FROM iso_accounts WHERE id = 1",
  );
  return rows[0].balance;
}

async function caseReadCommitted(admin: Client): Promise<void> {
  log("1. READ COMMITTED");
  await resetTables(admin);
  const a = await connect();
  const b = await connect();
  try {
    await a.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    console.log("A: BEGIN ISOLATION LEVEL READ COMMITTED");
    console.log(`A: SELECT balance -> ${await readBalance(a)}`);

    await b.query("UPDATE iso_accounts SET balance = 1100 WHERE id = 1");
    console.log("B: UPDATE iso_accounts SET balance = 1100 WHERE id = 1");
    await b.query("COMMIT");
    console.log("B: COMMIT");

    console.log(`A: SELECT balance again -> ${await readBalance(a)}  (sees the committed change)`);
    await a.query("COMMIT");
  } finally {
    await a.end();
    await b.end();
  }
}

async function caseRepeatableRead(admin: Client): Promise<void> {
  log("2. REPEATABLE READ");
  await resetTables(admin);
  const a = await connect();
  const b = await connect();
  try {
    await a.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    console.log("A: BEGIN ISOLATION LEVEL REPEATABLE READ");
    console.log(`A: SELECT balance -> ${await readBalance(a)}`);

    await b.query("UPDATE iso_accounts SET balance = 1100 WHERE id = 1");
    console.log("B: UPDATE iso_accounts SET balance = 1100 WHERE id = 1");
    await b.query("COMMIT");
    console.log("B: COMMIT");

    console.log(`A: SELECT balance again -> ${await readBalance(a)}  (still the first snapshot)`);
    await a.query("COMMIT");
  } finally {
    await a.end();
    await b.end();
  }
}

async function caseSerializable(admin: Client): Promise<void> {
  log("3. SERIALIZABLE");
  await resetTables(admin);
  const a = await connect();
  const b = await connect();
  try {
    await a.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await b.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    console.log("A: BEGIN ISOLATION LEVEL SERIALIZABLE");
    console.log("B: BEGIN ISOLATION LEVEL SERIALIZABLE");
    console.log(`A: SELECT balance -> ${await readBalance(a)}`);
    console.log(`B: SELECT balance -> ${await readBalance(b)}`);

    await a.query("UPDATE iso_accounts SET balance = balance - 100 WHERE id = 1");
    console.log("A: UPDATE ... balance = balance - 100");

    const bUpdate = b
      .query("UPDATE iso_accounts SET balance = balance - 200 WHERE id = 1")
      .then(() => ({ ok: true as const }))
      .catch((err: { code?: string; message?: string }) => ({ ok: false as const, err }));

    await a.query("COMMIT");
    console.log("A: COMMIT");

    const outcome = await bUpdate;
    if (outcome.ok) {
      console.log("B: UPDATE ... balance = balance - 200 -> succeeded (unexpected)");
      await b.query("COMMIT");
    } else {
      console.log(`B: UPDATE failed with SQLSTATE ${outcome.err.code} (${outcome.err.message})`);
      await b.query("ROLLBACK");
    }
  } finally {
    await a.end();
    await b.end();
  }
}

async function caseRepeatableReadJoin(admin: Client): Promise<void> {
  log("4. REPEATABLE READ WITH A JOIN");
  await resetTables(admin);
  const a = await connect();
  const b = await connect();
  const joinSql = `SELECT a.balance::text AS balance, u.name
                      FROM iso_accounts a JOIN iso_users u ON u.id = a.owner_id
                     WHERE a.id = 1`;
  try {
    await a.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    console.log("A: BEGIN ISOLATION LEVEL REPEATABLE READ");
    const first = await a.query<{ balance: string; name: string }>(joinSql);
    console.log(`A: JOIN -> balance=${first.rows[0].balance}, owner=${first.rows[0].name}`);

    await b.query("UPDATE iso_users SET name = 'Asha K' WHERE id = 1");
    await b.query("UPDATE iso_accounts SET balance = 1100 WHERE id = 1");
    await b.query("COMMIT");
    console.log("B: UPDATE iso_users.name = 'Asha K'; UPDATE balance = 1100; COMMIT");

    const second = await a.query<{ balance: string; name: string }>(joinSql);
    console.log(
      `A: JOIN again -> balance=${second.rows[0].balance}, owner=${second.rows[0].name}  (snapshot held across both tables)`,
    );
    await a.query("COMMIT");
  } finally {
    await a.end();
    await b.end();
  }
}

async function main(): Promise<void> {
  const admin = await connect();
  try {
    await caseReadCommitted(admin);
    await caseRepeatableRead(admin);
    await caseSerializable(admin);
    await caseRepeatableReadJoin(admin);
  } finally {
    await admin.query("DROP TABLE IF EXISTS iso_accounts");
    await admin.query("DROP TABLE IF EXISTS iso_users");
    await admin.end();
  }
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
