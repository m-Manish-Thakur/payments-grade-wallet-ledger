import { Queryable } from "../../db/pool";

export interface RiskRuleRow {
  id: string;
  code: string;
  name: string;
  description: string;
  enabled: boolean;
  action: "hold" | "flag";
  threshold_amount: string | null;
  threshold_count: number | null;
  window_minutes: number | null;
}

const RULE_COLUMNS =
  "id, code, name, description, enabled, action, threshold_amount, threshold_count, window_minutes";

export async function listEnabledRules(db: Queryable): Promise<RiskRuleRow[]> {
  const { rows } = await db.query<RiskRuleRow>(
    `SELECT ${RULE_COLUMNS} FROM risk_rules WHERE enabled = true ORDER BY id ASC`,
  );
  return rows;
}

export async function countRecentTransfers(
  db: Queryable,
  userId: string,
  windowMinutes: number,
): Promise<number> {
  const { rows } = await db.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count
       FROM transfers
      WHERE created_by_user_id = $1
        AND created_at >= now() - ($2::int * interval '1 minute')`,
    [userId, windowMinutes],
  );
  return rows[0]?.count ?? 0;
}

export interface RiskFlagRow {
  id: string;
  transfer_id: string;
  rule_id: string | null;
  rule_code: string;
  action: "hold" | "flag";
  decision_status: "open" | "released" | "reversed";
  llm_label: string | null;
  llm_explanation: string | null;
  explained_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const FLAG_COLUMNS = `id, transfer_id, rule_id, rule_code, action, decision_status,
  llm_label, llm_explanation, explained_at, created_at, updated_at`;

export async function insertRiskFlags(
  db: Queryable,
  transferId: string,
  fired: { ruleId: string; ruleCode: string; action: "hold" | "flag" }[],
): Promise<void> {
  if (fired.length === 0) return;
  const params: string[] = [];
  const tuples: string[] = [];
  fired.forEach((f, i) => {
    const base = i * 4;
    tuples.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4})`);
    params.push(transferId, f.ruleId, f.ruleCode, f.action);
  });
  await db.query(
    `INSERT INTO risk_flags (transfer_id, rule_id, rule_code, action)
     VALUES ${tuples.join(", ")}`,
    params,
  );
}

export async function getFlagsByTransfer(
  db: Queryable,
  transferId: string,
): Promise<RiskFlagRow[]> {
  const { rows } = await db.query<RiskFlagRow>(
    `SELECT ${FLAG_COLUMNS} FROM risk_flags WHERE transfer_id = $1 ORDER BY id ASC`,
    [transferId],
  );
  return rows;
}

export async function setFlagsDecision(
  db: Queryable,
  transferId: string,
  decision: "released" | "reversed",
): Promise<void> {
  await db.query(
    `UPDATE risk_flags SET decision_status = $2, updated_at = now() WHERE transfer_id = $1`,
    [transferId, decision],
  );
}

export interface RiskQueueRow {
  id: string;
  type: string;
  status: string;
  amount: string;
  currency: string;
  from_account_id: string | null;
  to_account_id: string | null;
  created_by_user_id: string | null;
  note: string | null;
  flagged: boolean;
  created_at: Date;
  flags: {
    ruleCode: string;
    action: string;
    decisionStatus: string;
    llmLabel: string | null;
  }[];
}

export async function selectRiskQueue(db: Queryable, limit: number): Promise<RiskQueueRow[]> {
  const { rows } = await db.query<RiskQueueRow>(
    `SELECT t.id, t.type, t.status, t.amount, t.currency,
            t.from_account_id, t.to_account_id, t.created_by_user_id,
            t.note, t.flagged, t.created_at,
            COALESCE(
              json_agg(
                json_build_object(
                  'ruleCode', rf.rule_code,
                  'action', rf.action,
                  'decisionStatus', rf.decision_status,
                  'llmLabel', rf.llm_label
                )
              ) FILTER (WHERE rf.id IS NOT NULL),
              '[]'
            ) AS flags
       FROM transfers t
       LEFT JOIN risk_flags rf ON rf.transfer_id = t.id
      WHERE t.status = 'held' OR t.flagged = true
      GROUP BY t.id
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT $1`,
    [limit],
  );
  return rows;
}

export interface FlagToExplainRow {
  flag_id: string;
  rule_code: string;
  rule_description: string;
  transfer_id: string;
  transfer_type: string;
  amount: string;
  note: string | null;
  created_by_user_id: string | null;
}

export async function selectUnexplainedFlagsToday(db: Queryable): Promise<FlagToExplainRow[]> {
  const { rows } = await db.query<FlagToExplainRow>(
    `SELECT rf.id::text AS flag_id,
            rf.rule_code,
            COALESCE(r.description, rf.rule_code) AS rule_description,
            t.id::text AS transfer_id,
            t.type AS transfer_type,
            t.amount::text AS amount,
            t.note,
            t.created_by_user_id::text AS created_by_user_id
       FROM risk_flags rf
       JOIN transfers t ON t.id = rf.transfer_id
       LEFT JOIN risk_rules r ON r.id = rf.rule_id
      WHERE rf.explained_at IS NULL
        AND rf.created_at::date = CURRENT_DATE
      ORDER BY rf.id ASC
      LIMIT 500`,
  );
  return rows;
}

export interface RecentTransferRow {
  id: string;
  type: string;
  amount: string;
  from_account_id: string | null;
  to_account_id: string | null;
  note: string | null;
  created_at: Date;
}

export async function getRecentTransfersForUser(
  db: Queryable,
  userId: string,
  limit: number,
): Promise<RecentTransferRow[]> {
  const { rows } = await db.query<RecentTransferRow>(
    `SELECT id, type, amount::text AS amount, from_account_id, to_account_id,
            note, created_at
       FROM transfers
      WHERE created_by_user_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2`,
    [userId, limit],
  );
  return rows;
}

export async function updateFlagExplanation(
  db: Queryable,
  flagId: string,
  params: { explanation: string; label: string },
): Promise<void> {
  await db.query(
    `UPDATE risk_flags
        SET llm_explanation = $2, llm_label = $3, explained_at = now(), updated_at = now()
      WHERE id = $1`,
    [flagId, params.explanation, params.label],
  );
}

