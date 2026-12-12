import { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { Errors } from "../../lib/errors";

const uuidSchema = z.string().uuid();

export function requireIdempotencyKey(req: Request, _res: Response, next: NextFunction): void {
  const raw = req.header("Idempotency-Key");
  if (!raw) {
    next(Errors.idempotencyKeyRequired());
    return;
  }
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success) {
    next(Errors.idempotencyKeyInvalid());
    return;
  }
  req.idempotencyKey = parsed.data;
  next();
}
