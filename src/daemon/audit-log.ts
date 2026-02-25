import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { FailureReason } from "../shared/types.js";

export type AuditAction = "start" | "stop" | "kill" | "delete";

export interface AuditEntry {
  timestamp: string;
  action: AuditAction;
  sessionId: string;
  command?: string;
  signal?: string;
  failureReason?: FailureReason;
}

export class AuditLog {
  private readonly filePath: string;

  public constructor(private readonly dataDir: string) {
    this.filePath = path.join(this.dataDir, "audit.jsonl");
  }

  public append(entry: Omit<AuditEntry, "timestamp">): void {
    mkdirSync(this.dataDir, { recursive: true });
    appendFileSync(
      this.filePath,
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        ...entry,
      })}\n`,
      "utf8",
    );
  }
}
