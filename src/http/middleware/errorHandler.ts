import { randomUUID } from "node:crypto";
import { NextFunction, Request, Response } from "express";
import { isAppError } from "../../lib/errors";
import { logger } from "../../lib/logger";

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    code: "NOT_FOUND",
    message: `No route for ${req.method} ${req.path}`,
    request_id: req.id ?? randomUUID(),
  });
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = req.id ?? randomUUID();

  if (isAppError(err)) {
    if (err.statusCode >= 500) {
      logger.error({ err, requestId }, "request failed");
    } else {
      logger.warn({ code: err.code, requestId, message: err.message }, "request rejected");
    }
    res.status(err.statusCode).json({
      code: err.code,
      message: err.message,
      request_id: requestId,
    });
    return;
  }

  logger.error({ err, requestId }, "unhandled error");
  res.status(500).json({
    code: "INTERNAL_ERROR",
    message: "Internal server error",
    request_id: requestId,
  });
}
