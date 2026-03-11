import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getDataDir, getSocketPath } from "./ipc-transport.js";

export interface DaemonState {
  pid: number;
  startedAt: string;
  socketPath: string;
}

function isDaemonState(value: unknown): value is DaemonState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return typeof candidate.pid === "number" && typeof candidate.startedAt === "string" && typeof candidate.socketPath === "string";
}

export function getDaemonStatePath(dataDir = getDataDir()): string {
  return path.join(dataDir, "daemon.json");
}

export function writeDaemonState(state: DaemonState, dataDir = getDataDir()): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(getDaemonStatePath(dataDir), `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

export function readDaemonState(dataDir = getDataDir()): DaemonState | undefined {
  try {
    const parsed = JSON.parse(readFileSync(getDaemonStatePath(dataDir), "utf8")) as unknown;
    if (isDaemonState(parsed)) {
      return parsed;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

export function removeDaemonState(dataDir = getDataDir()): void {
  rmSync(getDaemonStatePath(dataDir), { force: true });
}

export function createCurrentDaemonState(): DaemonState {
  return {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    socketPath: getSocketPath(),
  };
}
