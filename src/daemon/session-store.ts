import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SESSION_DIR_NAME } from "../shared/constants.js";
import { assertValidSessionId } from "../shared/session-id.js";
import type { Session } from "../shared/types.js";

const SESSION_METADATA_FILE = "session.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!isRecord(value)) {
    return false;
  }

  return Object.values(value).every((entry) => typeof entry === "string");
}

function toSession(value: unknown): Session | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  if (typeof value.id !== "string" || typeof value.command !== "string" || typeof value.status !== "string") {
    return undefined;
  }

  if (typeof value.startedAt !== "string" || !isStringRecord(value.tags) || !isRecord(value.metadata)) {
    return undefined;
  }

  if (value.backendType !== "local-pty") {
    return undefined;
  }

  if (typeof value.failureReason !== "string" || typeof value.noOutputTimeoutMs !== "number") {
    return undefined;
  }

  try {
    assertValidSessionId(value.id);
  } catch {
    return undefined;
  }

  return value as unknown as Session;
}

export function getSessionsDir(dataDir: string): string {
  return path.join(dataDir, SESSION_DIR_NAME);
}

export function getSessionDir(dataDir: string, sessionId: string): string {
  return path.join(getSessionsDir(dataDir), assertValidSessionId(sessionId));
}

export function getSessionMetadataPath(dataDir: string, sessionId: string): string {
  return path.join(getSessionDir(dataDir, sessionId), SESSION_METADATA_FILE);
}

export function writeSessionMetadata(dataDir: string, session: Session): void {
  const sessionDir = getSessionDir(dataDir, session.id);
  mkdirSync(sessionDir, { recursive: true });
  writeFileSync(getSessionMetadataPath(dataDir, session.id), `${JSON.stringify(session, null, 2)}\n`, "utf8");
}

export function deleteSessionMetadata(dataDir: string, sessionId: string): void {
  rmSync(getSessionDir(dataDir, sessionId), { recursive: true, force: true });
}

export function readAllSessionMetadata(dataDir: string): Session[] {
  const sessionsDir = getSessionsDir(dataDir);

  let entries: string[] = [];
  try {
    entries = readdirSync(sessionsDir);
  } catch {
    return [];
  }

  const sessions: Session[] = [];

  for (const sessionId of entries) {
    try {
      const metadataPath = getSessionMetadataPath(dataDir, sessionId);
      const raw = readFileSync(metadataPath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      const session = toSession(parsed);
      if (session) {
        sessions.push(session);
      }
    } catch {
      // Skip malformed or missing metadata files.
    }
  }

  return sessions.sort((left, right) => left.id.localeCompare(right.id));
}
