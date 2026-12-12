import { Pool, PoolClient } from "pg";
import { env } from "../config/env";
import { logger } from "../lib/logger";

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  application_name: "wallet-ledger",
});

pool.on("error", (err) => {
  logger.error({ err }, "unexpected idle postgres client error");
});

export type Queryable = Pool | PoolClient;

export async function closePool(): Promise<void> {
  await pool.end();
}
