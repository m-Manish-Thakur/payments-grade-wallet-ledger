import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/asyncHandler";
import { Errors, errorCodes } from "../../lib/errors";
import { bigintIdSchema } from "../../lib/schemas";
import { parseOrThrow } from "../../lib/validate";
import { requireIdempotencyKey } from "../../http/middleware/idempotencyKey";
import { runIdempotent } from "../idempotency/idempotency.service";
import {
  getReconciliationIssues,
  getReconciliationRun,
  startReconciliation,
} from "./reconciliation.service";

const router = Router();

router.post(
  "/reconciliation/run",
  requireIdempotencyKey,
  asyncHandler(async (req, res) => {
    const result = await runIdempotent({
      scope: "admin",
      userId: null,
      key: req.idempotencyKey!,
      body: req.body,
      handler: async () => {
        const runId = await startReconciliation("manual", "api");
        if (!runId) {
          throw Errors.conflict(
            errorCodes.RECONCILIATION_ALREADY_RUNNING,
            "A reconciliation run is already in progress",
          );
        }
        return { statusCode: 202, body: { runId, status: "running" } };
      },
    });

    res.status(result.statusCode).json(result.body);
  }),
);

const runParams = z.object({ id: bigintIdSchema });

router.get(
  "/reconciliation/runs/:id",
  asyncHandler(async (req, res) => {
    const { id } = parseOrThrow(runParams, req.params);

    const run = await getReconciliationRun(id);
    if (!run) {
      throw Errors.notFound(errorCodes.RECONCILIATION_NOT_FOUND, `Reconciliation run ${id} not found`);
    }
    const issues = await getReconciliationIssues(id);

    res.status(200).json({
      run: {
        id: run.id,
        triggeredBy: run.triggered_by,
        status: run.status,
        startedAt: run.started_at,
        finishedAt: run.finished_at,
        checksTotal: run.checks_total,
        checksPassed: run.checks_passed,
        issuesFound: run.issues_found,
        error: run.error,
      },
      issues: issues.map((issue) => ({
        id: issue.id,
        check: issue.check_name,
        entityType: issue.entity_type,
        entityId: issue.entity_id,
        expected: issue.expected,
        actual: issue.actual,
        details: issue.details,
        createdAt: issue.created_at,
      })),
    });
  }),
);

export default router;
