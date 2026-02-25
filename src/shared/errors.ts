export type ErrorCode =
  | "ERR_SESSION_EXISTS"
  | "ERR_SESSION_NOT_FOUND"
  | "ERR_MAX_SESSIONS"
  | "ERR_INVALID_SIGNAL"
  | "ERR_POLICY_DENIED"
  | "ERR_DAEMON_UNAVAILABLE"
  | "ERR_INVALID_PARAMS"
  | "ERR_INTERNAL";

export class DeepLatchError extends Error {
  public readonly code: ErrorCode;
  public readonly details?: Record<string, unknown>;

  public constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "DeepLatchError";
    this.code = code;
    this.details = details;
  }
}

export function normalizeError(error: unknown): DeepLatchError {
  if (error instanceof DeepLatchError) {
    return error;
  }

  if (error instanceof Error) {
    return new DeepLatchError("ERR_INTERNAL", error.message);
  }

  return new DeepLatchError("ERR_INTERNAL", "Unknown error");
}
