import { Queryable } from "../../db/pool";
import { countRecentTransfers, listEnabledRules, RiskRuleRow } from "./risk.repo";

export interface FiredRule {
  rule: RiskRuleRow;
  action: "hold" | "flag";
}

export interface RuleEvaluationInput {
  userId: string | null;
  amount: bigint;
  fromAccountId: string;
  toAccountId: string;
}

/**
 * Evaluates the enabled rules inside the transfer transaction, before commit.
 * Thresholds come from the risk_rules table, never from code.
 *
 * Indexes that keep each rule fast:
 *   LARGE_AMOUNT  - no lookup, pure comparison against the amount.
 *   HIGH_VELOCITY - transfers_created_by_created_idx (created_by_user_id, created_at DESC).
 */
export async function evaluateRules(
  db: Queryable,
  input: RuleEvaluationInput,
): Promise<FiredRule[]> {
  if (!input.userId) return [];

  const rules = await listEnabledRules(db);
  const fired: FiredRule[] = [];

  for (const rule of rules) {
    let hit = false;
    switch (rule.code) {
      case "LARGE_AMOUNT":
        hit =
          rule.threshold_amount !== null &&
          input.amount >= BigInt(rule.threshold_amount);
        break;
      case "HIGH_VELOCITY":
        if (rule.threshold_count !== null && rule.window_minutes !== null) {
          const recent = await countRecentTransfers(db, input.userId, rule.window_minutes);
          hit = recent >= rule.threshold_count;
        }
        break;
      default:
        // A rule exists with no evaluator: leave it dormant rather than guess.
        hit = false;
    }
    if (hit) fired.push({ rule, action: rule.action });
  }

  return fired;
}
