import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DeepLatchClient } from "../api/client.js";
import { readDaemonState, removeDaemonState } from "../shared/daemon-state.js";
import { getDataDir, getSocketPath } from "../shared/ipc-transport.js";

export interface DaemonControlStatus {
  running: boolean;
  pid?: number;
  startedAt?: string;
  dataDir: string;
  socketPath: string;
}

async function isDaemonRunning(): Promise<boolean> {
  const client = new DeepLatchClient();

  try {
    await client.ping();
    return true;
  } catch {
    return false;
  } finally {
    client.disconnect();
  }
}

async function waitForCondition(check: () => Promise<boolean>, timeoutMs: number, intervalMs = 100): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await check()) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

function getDaemonEntryPath(): string {
  const baseDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(baseDir, "./daemon/index.js"),
    path.resolve(baseDir, "../daemon/index.js"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0]!;
}

export async function startDaemonProcess(): Promise<DaemonControlStatus & { started?: boolean }> {
  const existingState = readDaemonState();
  if (await isDaemonRunning()) {
    return { running: true, ...(existingState ?? {}), dataDir: getDataDir(), socketPath: getSocketPath() };
  }

  if (existingState) {
    removeDaemonState();
  }

  const child = spawn(process.execPath, [getDaemonEntryPath()], {
    detached: true,
    stdio: "ignore",
    env: process.env,
    windowsHide: true,
  });
  child.unref();

  await waitForCondition(isDaemonRunning, 10_000);
  return { started: true, running: true, pid: child.pid, dataDir: getDataDir(), socketPath: getSocketPath() };
}

export async function stopDaemonProcess(): Promise<{ stopped: boolean; running?: boolean; pid?: number }> {
  const state = readDaemonState();
  if (!state) {
    if (!(await isDaemonRunning())) {
      return { stopped: false, running: false };
    }

    throw new Error("daemon state file missing; cannot determine daemon pid");
  }

  try {
    process.kill(state.pid, "SIGTERM");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes("ESRCH")) {
      throw error;
    }
  }

  await waitForCondition(async () => !(await isDaemonRunning()), 10_000);
  removeDaemonState();
  return { stopped: true, pid: state.pid };
}

export async function getDaemonStatus(): Promise<DaemonControlStatus> {
  const state = readDaemonState();
  const running = await isDaemonRunning();

  if (!running && state) {
    removeDaemonState();
  }

  return {
    running,
    pid: running ? state?.pid : undefined,
    startedAt: running ? state?.startedAt : undefined,
    dataDir: getDataDir(),
    socketPath: getSocketPath(),
  };
}
