import { PoolClient } from "pg";
import { withTransaction } from "../../db/transaction";
import { Errors } from "../../lib/errors";
import { hashRequestBody } from "../../lib/hash";

export interface HttpResult {
  statusCode: number;
  body: unknown;
}

export interface RunIdempotentOptions {
  /** 'user:<id>' or 'admin' or 'signup'. */
  scope: string;
  userId: string | null;
  key: string;
  /** The raw parsed request body; hashed to detect key reuse with changes. */
  body: unknown;
  handler: (client: PoolClient) => Promise<HttpResult>;
}

interface IdempotencyRow {
  request_hash: string;
  status: "in_progress" | "completed" | "failed";
  response_status: number | null;
  response_body: unknown;
}

/**
 * Executes a money-changing request at most once per (scope, key).
 *
 * The insert and the work happen in ONE transaction: if the handler throws,
 * both roll back, so the client may safely retry. The unique constraint on
 * (scope, key) is what makes concurrent duplicates collapse into one winner.
 */
export async function runIdempotent(options: RunIdempotentOptions): Promise<HttpResult> {
  const requestHash = hashRequestBody(options.body);

  return withTransaction(async (client) => {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO idempotency_keys (scope, user_id, key, request_hash, status)
            VALUES ($1, $2, $3, $4, 'in_progress')
       ON CONFLICT (scope, key) DO NOTHING
         RETURNING id`,
      [options.scope, options.userId, options.key, requestHash],
    );

    if (inserted.rowCount === 0) {
      // Someone already owns this key. Under concurrency the INSERT waits for
      // the first transaction to finish, so we now see its committed result.
      const existing = await client.query<IdempotencyRow>(
        `SELECT request_hash, status, response_status, response_body
           FROM idempotency_keys
          WHERE scope = $1 AND key = $2`,
        [options.scope, options.key],
      );
      const row = existing.rows[0];
      if (!row) {
        throw Errors.conflict("CONFLICT", "Idempotency key conflict; please retry");
      }
      if (row.request_hash !== requestHash) {
        throw Errors.idempotencyReused();
      }
      if (row.status === "completed" && row.response_status !== null) {
        return { statusCode: row.response_status, body: row.response_body };
      }
      throw Errors.idempotencyInProgress();
    }

    const result = await options.handler(client);

    await client.query(
      `UPDATE idempotency_keys
          SET status = 'completed',
              response_status = $1,
              response_body = $2::jsonb
        WHERE id = $3`,
      [result.statusCode, JSON.stringify(result.body), inserted.rows[0].id],
    );

    return result;
  });
}
