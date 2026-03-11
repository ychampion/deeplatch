import { DeepLatchError } from "./errors.js";

const MAX_SESSION_ID_LENGTH = 128;
const SESSION_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const RESERVED_WINDOWS_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

export function assertValidSessionId(sessionId: string): string {
  if (typeof sessionId !== "string") {
    throw new DeepLatchError("ERR_INVALID_PARAMS", "session id must be a string");
  }

  const normalized = sessionId.trim();
  if (normalized.length === 0) {
    throw new DeepLatchError("ERR_INVALID_PARAMS", "session id is required");
  }

  if (normalized !== sessionId) {
    throw new DeepLatchError("ERR_INVALID_PARAMS", "session id cannot contain leading or trailing whitespace");
  }

  if (normalized.length > MAX_SESSION_ID_LENGTH) {
    throw new DeepLatchError(
      "ERR_INVALID_PARAMS",
      `session id cannot exceed ${MAX_SESSION_ID_LENGTH} characters`,
      { maxLength: MAX_SESSION_ID_LENGTH },
    );
  }

  if (normalized === "." || normalized === "..") {
    throw new DeepLatchError("ERR_INVALID_PARAMS", "session id cannot be '.' or '..'");
  }

  if (!SESSION_ID_PATTERN.test(normalized)) {
    throw new DeepLatchError(
      "ERR_INVALID_PARAMS",
      "session id may only contain letters, numbers, dots, underscores, and dashes",
    );
  }

  const upper = normalized.toUpperCase();
  if (RESERVED_WINDOWS_NAMES.has(upper)) {
    throw new DeepLatchError("ERR_INVALID_PARAMS", `session id '${normalized}' is reserved on Windows`);
  }

  return normalized;
}
