import { mkdtemp, rm } from "node:fs/promises";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface DaemonHandle {
  process: ChildProcess;
  dataDir: string;
  socketPath: string;
  stdout: string;
  stderr: string;
  stop: () => Promise<void>;
}

export interface AdapterHandle {
  process: ChildProcess;
  stdout: string;
  stderr: string;
  stop: () => Promise<void>;
}

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function getNodeExecutable(): string {
  return "node";
}

function getSocketPath(dataDir: string): string {
  if (process.platform === "win32") {
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    return `\\\\?\\pipe\\deeplatch-e2e-${suffix}`;
  }

  return path.join(dataDir, "daemon.sock");
}

export async function startDaemon(): Promise<DaemonHandle> {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-e2e-"));
  const socketPath = getSocketPath(dataDir);

  const child = spawn(getNodeExecutable(), ["dist/daemon/index.js"], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      DEEPLATCH_DATA_DIR: dataDir,
      DEEPLATCH_SOCKET_PATH: socketPath,
      DEEPLATCH_LOG_LEVEL: "error",
    },
    // macOS can surface posix_spawn errors in descendants when stdin is ignored.
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";

  child.stdout?.on("data", (chunk) => {
    stdout += chunk.toString("utf8");
  });

  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });

  await waitForSocket(socketPath, 10_000);

  return {
    process: child,
    dataDir,
    socketPath,
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
    stop: async () => {
      await stopChild(child);
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

export async function startMcpWebSocketAdapter(envOverrides: Record<string, string>): Promise<AdapterHandle> {
  const child = spawn(getNodeExecutable(), ["dist/mcp/websocket.js"], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      ...envOverrides,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";

  child.stdout?.on("data", (chunk) => {
    stdout += chunk.toString("utf8");
  });

  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });

  await waitForTcp("127.0.0.1", 8765, 10_000);

  return {
    process: child,
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
    stop: async () => {
      await stopChild(child);
    },
  };
}

export async function runCli(
  args: string[],
  envOverrides: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const child = spawn(getNodeExecutable(), ["dist/cli/index.js", ...args], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      ...envOverrides,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";

  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString("utf8");
  });

  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });

  const code = await new Promise<number>((resolve) => {
    child.on("close", (exitCode) => {
      resolve(exitCode ?? 1);
    });
  });

  return { code, stdout, stderr };
}

export function unixOrWindowsCommand(unixCommand: string, windowsCommand: string): string {
  return process.platform === "win32" ? windowsCommand : unixCommand;
}

export async function waitForCondition(
  check: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 50,
): Promise<void> {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    if (await check()) {
      return;
    }

    await sleep(intervalMs);
  }

  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

async function waitForSocket(socketPath: string, timeoutMs: number): Promise<void> {
  await waitForCondition(async () => {
    return await new Promise<boolean>((resolve) => {
      const socket = net.createConnection(socketPath);
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => {
        resolve(false);
      });
    });
  }, timeoutMs);
}

async function waitForTcp(host: string, port: number, timeoutMs: number): Promise<void> {
  await waitForCondition(async () => {
    return await new Promise<boolean>((resolve) => {
      const socket = net.createConnection({ host, port });
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => {
        resolve(false);
      });
    });
  }, timeoutMs);
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.killed) {
    return;
  }

  child.kill("SIGTERM");

  await Promise.race([
    new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    }),
    new Promise<void>((resolve) => {
      setTimeout(() => {
        if (child.exitCode === null) {
          child.kill("SIGKILL");
        }
        resolve();
      }, 2_000);
    }),
  ]);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
