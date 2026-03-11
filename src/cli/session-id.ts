import { randomBytes } from "node:crypto";

export function generateCliSessionId(now = new Date()): string {
  const timestamp = now.toISOString().replace(/[-:.TZ]/g, "");
  const suffix = randomBytes(3).toString("hex");
  return `cli-${timestamp}-${suffix}`;
}
