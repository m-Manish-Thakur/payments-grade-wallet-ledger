import cron, { ScheduledTask } from "node-cron";
import { env } from "../config/env";
import { closePool } from "../db/pool";
import { logger } from "../lib/logger";
import { startReconciliation } from "../modules/reconciliation/reconciliation.service";
import { runRiskExplainJob } from "./riskExplain.job";

const tasks: ScheduledTask[] = [];

async function reconciliationTick(): Promise<void> {
  try {
    const runId = await startReconciliation("cron", "cron");
    if (runId) logger.info({ runId }, "cron reconciliation started");
    else logger.info("cron reconciliation skipped: another run holds the lock");
  } catch (err) {
    logger.error({ err }, "cron reconciliation failed");
  }
}

async function riskExplainTick(): Promise<void> {
  try {
    await runRiskExplainJob();
  } catch (err) {
    logger.error({ err }, "cron risk explain failed");
  }
}

function main(): void {
  logger.info(
    { reconciliation: env.RECONCILIATION_CRON, riskExplain: env.RISK_EXPLAIN_CRON },
    "wallet worker started",
  );

  tasks.push(
    cron.schedule(env.RECONCILIATION_CRON, () => void reconciliationTick(), { timezone: "UTC" }),
  );
  tasks.push(
    cron.schedule(env.RISK_EXPLAIN_CRON, () => void riskExplainTick(), { timezone: "UTC" }),
  );

  const shutdown = (signal: string): void => {
    logger.info({ signal }, "worker shutting down");
    for (const task of tasks) task.stop();
    void closePool().finally(() => process.exit(0));
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main();
