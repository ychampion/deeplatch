import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Command } from "commander";
import { DeepLatchClient } from "../../api/client.js";
import { registerAsyncAction } from "./common.js";
import { startRepl } from "../repl/index.js";
import { readDaemonState, removeDaemonState } from "../../shared/daemon-state.js";

async function pingDaemon(): Promise<boolean> {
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

async function ensureDaemonReady(timeoutMs = 3_000, intervalMs = 300): Promise<void> {
  if (await pingDaemon()) {
    return;
  }

  if (readDaemonState()) {
    removeDaemonState();
  }

  const child = spawn(process.execPath, [getDaemonEntryPath()], {
    detached: true,
    stdio: "ignore",
    env: process.env,
    windowsHide: true,
  });
  child.unref();

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    if (await pingDaemon()) {
      return;
    }
  }

  throw new Error("DeepLatch daemon failed to start within 3 seconds");
}

export async function runReplCommand(): Promise<void> {
  await ensureDaemonReady();
  await startRepl();
  process.stdout.write("Daemon is still running in background. Use `deeplatch daemon stop` to stop it.\n");
}

export function registerReplCommand(program: Command): void {
  const command = program.command("repl").description("Open the interactive DeepLatch REPL (same as running `deeplatch`)");
  registerAsyncAction(command, async () => {
    await runReplCommand();
  });
}