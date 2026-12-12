import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { env } from "../config/env";
import { logger } from "../lib/logger";

const MIGRATIONS_DIR = process.env.MIGRATIONS_DIR ?? path.resolve(process.cwd(), "migrations");
// Arbitrary constant key so concurrent api/worker boots serialise migrations.
const ADVISORY_LOCK_KEY = 7712001;

export async function runMigrations(): Promise<{ applied: number; total: number }> {
  const client = new Client({ connectionString: env.DATABASE_URL, application_name: "wallet-migrate" });
  await client.connect();

  try {
    await client.query("SELECT pg_advisory_lock($1)", [ADVISORY_LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename    TEXT PRIMARY KEY,
        applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const appliedRows = await client.query<{ filename: string }>("SELECT filename FROM schema_migrations");
    const applied = new Set(appliedRows.rows.map((r) => r.filename));

    const files = (await readdir(MIGRATIONS_DIR))
      .filter((f) => f.endsWith(".sql"))
      .sort();

    let count = 0;
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      logger.info({ file }, "applying migration");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
        await client.query("COMMIT");
        count += 1;
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
    }

    logger.info({ applied: count, total: files.length }, "migrations up to date");
    return { applied: count, total: files.length };
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK_KEY]);
    } catch {
      // connection may already be broken
    }
    await client.end();
  }
}

if (require.main === module) {
  runMigrations().catch((err) => {
    logger.error({ err }, "migration run failed");
    process.exitCode = 1;
  });
}

