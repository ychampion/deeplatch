import { DEFAULT_NO_OUTPUT_TIMEOUT_MS, MIN_NO_OUTPUT_TIMEOUT_MS } from "./constants.js";
import { DeepLatchError } from "./errors.js";

export function normalizeNoOutputTimeoutMs(value?: number): number {
  if (value === undefined || value === null) {
    return DEFAULT_NO_OUTPUT_TIMEOUT_MS;
  }

  if (!Number.isFinite(value) || value < 0) {
    throw new DeepLatchError("ERR_INVALID_PARAMS", "noOutputTimeoutMs must be a non-negative number");
  }

  if (value !== 0 && value < MIN_NO_OUTPUT_TIMEOUT_MS) {
    throw new DeepLatchError(
      "ERR_INVALID_PARAMS",
      `noOutputTimeoutMs must be 0 or >= ${MIN_NO_OUTPUT_TIMEOUT_MS}`,
      { minMs: MIN_NO_OUTPUT_TIMEOUT_MS },
    );
  }

  return Math.floor(value);
}
