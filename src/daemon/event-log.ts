import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { MAX_EVENT_LOG_BYTES, SESSION_DIR_NAME } from "../shared/constants.js";
import { getDataDir } from "../shared/ipc-transport.js";
import { assertValidSessionId } from "../shared/session-id.js";
import type { OutputLine, SessionEvent } from "../shared/types.js";

function isOutputEvent(event: SessionEvent): event is SessionEvent & { type: "stdout" | "stderr" } {
  return event.type === "stdout" || event.type === "stderr";
}

export class EventLog {
  private readonly sessionDir: string;
  private readonly filePath: string;
  private readonly rotatedFilePath: string;
  private readonly maxFileBytes: number;

  public constructor(sessionId: string, dataDir = getDataDir(), options: { maxFileBytes?: number } = {}) {
    this.sessionDir = path.join(dataDir, SESSION_DIR_NAME, assertValidSessionId(sessionId));
    this.filePath = path.join(this.sessionDir, "events.jsonl");
    this.rotatedFilePath = path.join(this.sessionDir, "events.1.jsonl");
    this.maxFileBytes = options.maxFileBytes ?? MAX_EVENT_LOG_BYTES;
  }

  public async append(event: SessionEvent): Promise<void> {
    mkdirSync(this.sessionDir, { recursive: true });
    this.rotateIfNeeded();
    appendFileSync(this.filePath, `${JSON.stringify(event)}\n`, "utf8");
  }

  public async readAll(): Promise<SessionEvent[]> {
    return this.readAllSync();
  }

  public readAllSync(): SessionEvent[] {
    const entries = [this.rotatedFilePath, this.filePath];

    try {
      return entries.flatMap((filePath) => this.readFileEntries(filePath));
    } catch {
      return [];
    }
  }

  public async readOutputLines(): Promise<OutputLine[]> {
    return this.readOutputLinesSync();
  }

  public readOutputLinesSync(): OutputLine[] {
    const events = this.readAllSync();
    return events
      .filter(isOutputEvent)
      .map((event) => ({
        sequence: event.sequence,
        timestamp: event.timestamp,
        type: event.type,
        line: event.data,
      }));
  }

  private rotateIfNeeded(): void {
    if (!existsSync(this.filePath)) {
      return;
    }

    const size = statSync(this.filePath).size;
    if (size <= this.maxFileBytes) {
      return;
    }

    rmSync(this.rotatedFilePath, { force: true });
    renameSync(this.filePath, this.rotatedFilePath);
  }

  private readFileEntries(filePath: string): SessionEvent[] {
    try {
      const raw = readFileSync(filePath, "utf8");
      return raw
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as SessionEvent);
    } catch {
      return [];
    }
  }
}
