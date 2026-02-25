import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { SESSION_DIR_NAME } from "../shared/constants.js";
import { getDataDir } from "../shared/ipc-transport.js";
import type { OutputLine, SessionEvent } from "../shared/types.js";

function isOutputEvent(event: SessionEvent): event is SessionEvent & { type: "stdout" | "stderr" } {
  return event.type === "stdout" || event.type === "stderr";
}

export class EventLog {
  private readonly sessionDir: string;
  private readonly filePath: string;

  public constructor(sessionId: string, dataDir = getDataDir()) {
    this.sessionDir = path.join(dataDir, SESSION_DIR_NAME, sessionId);
    this.filePath = path.join(this.sessionDir, "events.jsonl");
  }

  public async append(event: SessionEvent): Promise<void> {
    mkdirSync(this.sessionDir, { recursive: true });
    appendFileSync(this.filePath, `${JSON.stringify(event)}\n`, "utf8");
  }

  public async readAll(): Promise<SessionEvent[]> {
    return this.readAllSync();
  }

  public readAllSync(): SessionEvent[] {
    try {
      const raw = readFileSync(this.filePath, "utf8");
      return raw
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as SessionEvent);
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
}
