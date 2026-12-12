import { PoolClient } from "pg";
import { pool } from "../db/pool";
import { isPgError } from "./errors";

/**
 * Takes the per-job row lock with NOWAIT and keeps the transaction open until
 * releaseJobLock is called. Returns null when another run already holds it.
 */
export async function acquireJobLock(jobName: string): Promise<PoolClient | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ job_name: string }>(
      "SELECT job_name FROM job_locks WHERE job_name = $1 FOR UPDATE NOWAIT",
      [jobName],
    );
    if (rows.length === 0) {
      throw new Error(`job_locks row '${jobName}' is missing; run migrations`);
    }
    return client;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    client.release();
    if (isPgError(err) && err.code === "55P03") return null; // lock_not_available
    throw err;
  }
}

export async function releaseJobLock(
  client: PoolClient,
  jobName: string,
  lockedBy: string,
): Promise<void> {
  try {
    await client.query(
      "UPDATE job_locks SET locked_at = now(), locked_by = $2 WHERE job_name = $1",
      [jobName, lockedBy],
    );
    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  } finally {
    client.release();
  }
}
