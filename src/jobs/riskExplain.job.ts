import { pool } from "../db/pool";
import { acquireJobLock, releaseJobLock } from "../lib/jobLock";
import { logger } from "../lib/logger";
import { getLlm } from "../llm";
import {
  getRecentTransfersForUser,
  selectUnexplainedFlagsToday,
  updateFlagExplanation,
} from "../modules/risk/risk.repo";

export async function runRiskExplainJob(): Promise<void> {
  const lock = await acquireJobLock("risk_explain");
  if (!lock) {
    logger.info("risk explain: another run holds the lock; skipping");
    return;
  }

  let explained = 0;
  try {
    const flags = await selectUnexplainedFlagsToday(pool);

    for (const flag of flags) {
      try {
        const recent = flag.created_by_user_id
          ? await getRecentTransfersForUser(pool, flag.created_by_user_id, 10)
          : [];

        const result = await getLlm().explainRisk({
          ruleCode: flag.rule_code,
          ruleDescription: flag.rule_description,
          transferType: flag.transfer_type,
          amount: flag.amount,
          note: flag.note,
          recentTransfers: recent.map((t) => ({
            id: t.id,
            type: t.type,
            amount: t.amount,
            direction: null,
            createdAt: t.created_at.toISOString(),
            note: t.note,
          })),
        });

        await updateFlagExplanation(pool, flag.flag_id, result);
        explained += 1;
      } catch (err) {
        logger.error({ err, flagId: flag.flag_id }, "failed to explain risk flag");
      }
    }

    logger.info({ explained, total: flags.length }, "risk explain job finished");
  } finally {
    await releaseJobLock(lock, "risk_explain", "worker");
  }
}
