import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Command } from "commander";
import { DeepLatchClient } from "../../api/client.js";
import { readDaemonState, removeDaemonState } from "../../shared/daemon-state.js";
import { getDataDir, getSocketPath } from "../../shared/ipc-transport.js";
import { registerAsyncAction } from "./common.js";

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
    path.resolve(baseDir, "../daemon/index.js"),
    path.resolve(baseDir, "../../daemon/index.js"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0]!;
}

export function registerDaemonCommand(program: Command): void {
  const daemon = program.command("daemon").description("Manage the DeepLatch daemon");

  const start = daemon.command("start").description("Start the daemon in the background");
  registerAsyncAction(start, async () => {
    const existingState = readDaemonState();
    if (await isDaemonRunning()) {
      process.stdout.write(
        `${JSON.stringify({ running: true, ...(existingState ?? {}), dataDir: getDataDir(), socketPath: getSocketPath() }, null, 2)}\n`,
      );
      return;
    }

    if (existingState) {
      removeDaemonState();
    }

    const child = spawn(process.execPath, [getDaemonEntryPath()], {
      detached: true,
      stdio: "ignore",
      env: process.env,
    });
    child.unref();

    await waitForCondition(isDaemonRunning, 10_000);

    process.stdout.write(
      `${JSON.stringify({ started: true, pid: child.pid, dataDir: getDataDir(), socketPath: getSocketPath() }, null, 2)}\n`,
    );
  });

  const stop = daemon.command("stop").description("Stop the running daemon");
  registerAsyncAction(stop, async () => {
    const state = readDaemonState();
    if (!state) {
      if (!(await isDaemonRunning())) {
        process.stdout.write(`${JSON.stringify({ stopped: false, running: false }, null, 2)}\n`);
        return;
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
    process.stdout.write(`${JSON.stringify({ stopped: true, pid: state.pid }, null, 2)}\n`);
  });

  const status = daemon.command("status").description("Show daemon status");
  registerAsyncAction(status, async () => {
    const state = readDaemonState();
    const running = await isDaemonRunning();

    if (!running && state) {
      removeDaemonState();
    }

    process.stdout.write(
      `${JSON.stringify(
        {
          running,
          pid: running ? state?.pid : undefined,
          startedAt: running ? state?.startedAt : undefined,
          dataDir: getDataDir(),
          socketPath: getSocketPath(),
        },
        null,
        2,
      )}\n`,
    );
  });
}
