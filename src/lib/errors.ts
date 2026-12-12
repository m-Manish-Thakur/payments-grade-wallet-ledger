/**
 * Error model. Every error surfaced to a client is rendered as exactly:
 *   { "code": string, "message": string, "request_id": string }
 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

interface PgErrorLike {
  code?: string;
  constraint?: string;
  detail?: string;
}

export function isPgError(err: unknown): err is PgErrorLike {
  return typeof err === "object" && err !== null && "code" in err;
}

export const errorCodes = {
  VALIDATION_ERROR: "VALIDATION_ERROR",
  NOT_FOUND: "NOT_FOUND",
  WALLET_NOT_FOUND: "WALLET_NOT_FOUND",
  USER_NOT_FOUND: "USER_NOT_FOUND",
  TRANSFER_NOT_FOUND: "TRANSFER_NOT_FOUND",
  INSUFFICIENT_FUNDS: "INSUFFICIENT_FUNDS",
  TRANSFER_NOT_REVERSIBLE: "TRANSFER_NOT_REVERSIBLE",
  CONFLICT: "CONFLICT",
  IDEMPOTENCY_KEY_REQUIRED: "IDEMPOTENCY_KEY_REQUIRED",
  IDEMPOTENCY_KEY_INVALID: "IDEMPOTENCY_KEY_INVALID",
  IDEMPOTENCY_KEY_REUSED: "IDEMPOTENCY_KEY_REUSED",
  IDEMPOTENCY_IN_PROGRESS: "IDEMPOTENCY_IN_PROGRESS",
  RECONCILIATION_ALREADY_RUNNING: "RECONCILIATION_ALREADY_RUNNING",
  RECONCILIATION_NOT_FOUND: "RECONCILIATION_NOT_FOUND",
  UNSUPPORTED_QUESTION: "UNSUPPORTED_QUESTION",
  RISK_DECISION_INVALID: "RISK_DECISION_INVALID",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;

export const Errors = {
  validation: (message = "Request validation failed") =>
    new AppError(422, errorCodes.VALIDATION_ERROR, message),
  notFound: (code: string, message: string) => new AppError(404, code, message),
  insufficientFunds: (message = "Insufficient funds") =>
    new AppError(409, errorCodes.INSUFFICIENT_FUNDS, message),
  conflict: (code: string, message: string) => new AppError(409, code, message),
  idempotencyKeyRequired: () =>
    new AppError(400, errorCodes.IDEMPOTENCY_KEY_REQUIRED, "Idempotency-Key header is required"),
  idempotencyKeyInvalid: () =>
    new AppError(422, errorCodes.IDEMPOTENCY_KEY_INVALID, "Idempotency-Key must be a UUID"),
  idempotencyReused: () =>
    new AppError(
      422,
      errorCodes.IDEMPOTENCY_KEY_REUSED,
      "Idempotency-Key was already used with a different request body",
    ),
  idempotencyInProgress: () =>
    new AppError(409, errorCodes.IDEMPOTENCY_IN_PROGRESS, "A request with this Idempotency-Key is still in progress"),
  unsupportedQuestion: () =>
    new AppError(
      422,
      errorCodes.UNSUPPORTED_QUESTION,
      "I can only answer four kinds of questions: total sent to a person, total received, largest transfer, and number of transfers for a date range.",
    ),
};
