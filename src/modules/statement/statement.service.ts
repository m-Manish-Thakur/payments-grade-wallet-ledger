import { z } from "zod";
import { pool } from "../../db/pool";
import { Errors } from "../../lib/errors";
import { formatPaise } from "../../lib/money";
import { isoDateSchema } from "../../lib/schemas";
import { getLlm } from "../../llm";
import { listWalletAccountIds } from "../wallets/wallets.repo";

const planSchema = z.object({
  type: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  counterparty: z.string().trim().min(1).max(200).optional(),
  from: isoDateSchema,
  to: isoDateSchema,
});

export type StatementPlan = z.infer<typeof planSchema>;

export interface StatementAnswer {
  question: string;
  answer: string;
  value: string;
  transferIds: string[];
  interpreted: StatementPlan;
}

function parseDay(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date));
}

function toRange(from: string, to: string): { fromTs: Date; toTsExclusive: Date } {
  const fromTs = parseDay(from);
  const toStart = parseDay(to);
  const toTsExclusive = new Date(toStart.getTime() + 24 * 60 * 60 * 1000);
  return { fromTs, toTsExclusive };
}

export async function askStatement(userId: string, question: string): Promise<StatementAnswer> {
  const accountIds = await listWalletAccountIds(pool, userId);

  // The LLM only proposes a structured plan. It never writes SQL.
  const raw = await getLlm().parseStatementQuestion(question);
  const parsed = planSchema.safeParse(raw);
  if (!parsed.success) throw Errors.unsupportedQuestion();
  const plan = parsed.data;

  const { fromTs, toTsExclusive } = toRange(plan.from, plan.to);
  if (fromTs.getTime() >= toTsExclusive.getTime()) throw Errors.unsupportedQuestion();

  if (accountIds.length === 0) {
    return {
      question,
      answer: "You do not have any wallets yet.",
      value: "0",
      transferIds: [],
      interpreted: plan,
    };
  }

  switch (plan.type) {
    case 1:
      return answerTotalSent(userId, question, plan, accountIds, fromTs, toTsExclusive);
    case 2:
      return answerTotalReceived(userId, question, plan, accountIds, fromTs, toTsExclusive);
    case 3:
      return answerLargestTransfer(userId, question, plan, accountIds, fromTs, toTsExclusive);
    case 4:
      return answerTransferCount(userId, question, plan, accountIds, fromTs, toTsExclusive);
  }
}

async function answerTotalSent(
  _userId: string,
  question: string,
  plan: StatementPlan,
  accountIds: string[],
  fromTs: Date,
  toTsExclusive: Date,
): Promise<StatementAnswer> {
  const counterparty = plan.counterparty;
  if (!counterparty) throw Errors.unsupportedQuestion();

  const { rows } = await pool.query<{ total: string; transfer_ids: string[] }>(
    `SELECT COALESCE(SUM(e.amount), 0)::text AS total,
            COALESCE(array_agg(DISTINCT t.id::text), ARRAY[]::text[]) AS transfer_ids
       FROM ledger_entries e
       JOIN transfers t ON t.id = e.transfer_id
      WHERE e.account_id = ANY($1::bigint[])
        AND e.direction = 'debit'
        AND t.type = 'peer'
        AND t.status = 'posted'
        AND t.created_at >= $2
        AND t.created_at < $3
        AND EXISTS (
          SELECT 1
            FROM ledger_entries ce
            JOIN accounts ca ON ca.id = ce.account_id
            JOIN users cu ON cu.id = ca.owner_user_id
           WHERE ce.transfer_id = t.id
             AND ce.direction = 'credit'
             AND cu.name ILIKE $4
        )`,
    [accountIds, fromTs.toISOString(), toTsExclusive.toISOString(), `%${counterparty}%`],
  );

  const total = rows[0]?.total ?? "0";
  const transferIds = rows[0]?.transfer_ids ?? [];
  return {
    question,
    answer: `You sent INR ${formatPaise(total)} to ${counterparty} between ${plan.from} and ${plan.to}, across ${transferIds.length} transfer(s).`,
    value: total,
    transferIds,
    interpreted: plan,
  };
}

async function answerTotalReceived(
  _userId: string,
  question: string,
  plan: StatementPlan,
  accountIds: string[],
  fromTs: Date,
  toTsExclusive: Date,
): Promise<StatementAnswer> {
  const { rows } = await pool.query<{ total: string; transfer_ids: string[] }>(
    `SELECT COALESCE(SUM(e.amount), 0)::text AS total,
            COALESCE(array_agg(DISTINCT t.id::text), ARRAY[]::text[]) AS transfer_ids
       FROM ledger_entries e
       JOIN transfers t ON t.id = e.transfer_id
      WHERE e.account_id = ANY($1::bigint[])
        AND e.direction = 'credit'
        AND t.type = 'peer'
        AND t.status = 'posted'
        AND t.created_at >= $2
        AND t.created_at < $3`,
    [accountIds, fromTs.toISOString(), toTsExclusive.toISOString()],
  );

  const total = rows[0]?.total ?? "0";
  const transferIds = rows[0]?.transfer_ids ?? [];
  return {
    question,
    answer: `You received INR ${formatPaise(total)} between ${plan.from} and ${plan.to}, across ${transferIds.length} transfer(s).`,
    value: total,
    transferIds,
    interpreted: plan,
  };
}

async function answerLargestTransfer(
  _userId: string,
  question: string,
  plan: StatementPlan,
  accountIds: string[],
  fromTs: Date,
  toTsExclusive: Date,
): Promise<StatementAnswer> {
  const { rows } = await pool.query<{ id: string; amount: string }>(
    `SELECT t.id::text AS id, t.amount::text AS amount
       FROM transfers t
      WHERE (t.from_account_id = ANY($1::bigint[]) OR t.to_account_id = ANY($1::bigint[]))
        AND t.status = 'posted'
        AND t.created_at >= $2
        AND t.created_at < $3
      ORDER BY t.amount DESC, t.id ASC
      LIMIT 1`,
    [accountIds, fromTs.toISOString(), toTsExclusive.toISOString()],
  );

  const row = rows[0];
  if (!row) {
    return {
      question,
      answer: `You had no transfers between ${plan.from} and ${plan.to}.`,
      value: "0",
      transferIds: [],
      interpreted: plan,
    };
  }
  return {
    question,
    answer: `Your largest transfer between ${plan.from} and ${plan.to} was INR ${formatPaise(row.amount)} (transfer ${row.id}).`,
    value: row.amount,
    transferIds: [row.id],
    interpreted: plan,
  };
}

async function answerTransferCount(
  _userId: string,
  question: string,
  plan: StatementPlan,
  accountIds: string[],
  fromTs: Date,
  toTsExclusive: Date,
): Promise<StatementAnswer> {
  const { rows } = await pool.query<{ count: number; transfer_ids: string[] }>(
    `SELECT COUNT(*)::int AS count,
            COALESCE(array_agg(t.id::text), ARRAY[]::text[]) AS transfer_ids
       FROM transfers t
      WHERE (t.from_account_id = ANY($1::bigint[]) OR t.to_account_id = ANY($1::bigint[]))
        AND t.status = 'posted'
        AND t.created_at >= $2
        AND t.created_at < $3`,
    [accountIds, fromTs.toISOString(), toTsExclusive.toISOString()],
  );

  const count = rows[0]?.count ?? 0;
  const transferIds = rows[0]?.transfer_ids ?? [];
  return {
    question,
    answer: `You had ${count} transfer(s) between ${plan.from} and ${plan.to}.`,
    value: String(count),
    transferIds,
    interpreted: plan,
  };
}
