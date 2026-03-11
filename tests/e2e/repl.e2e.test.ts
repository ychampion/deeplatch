import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pty from "node-pty";
import { runCli, startDaemon, waitForCondition } from "./helpers.js";

function stripAnsi(value: string): string {
  return value.replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "");
}

function createSocketPath(dataDir: string): string {
  if (process.platform === "win32") {
    return `\\\\?\\pipe\\deeplatch-repl-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  }

  return path.join(dataDir, "daemon.sock");
}

describe("deeplatch repl", () => {
  const cleanup: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanup.length > 0) {
      await cleanup.pop()?.();
    }
  });

  it("shows repl help from the CLI", async () => {
    const daemon = await startDaemon();
    cleanup.push(daemon.stop);

    const result = await runCli(["repl", "--help"], {
      DEEPLATCH_DATA_DIR: daemon.dataDir,
      DEEPLATCH_SOCKET_PATH: daemon.socketPath,
      DEEPLATCH_LOG_LEVEL: "error",
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("interactive DeepLatch REPL");
    expect(result.stdout).toContain("repl");
  });

  it("opens the Ink REPL in a real PTY, runs /help, and exits", async () => {
    const daemon = await startDaemon();
    cleanup.push(daemon.stop);

    const terminal = pty.spawn(process.execPath, ["dist/cli/index.js", "repl"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DEEPLATCH_DATA_DIR: daemon.dataDir,
        DEEPLATCH_SOCKET_PATH: daemon.socketPath,
        DEEPLATCH_LOG_LEVEL: "error",
        TERM: "xterm-256color",
      },
      cols: 120,
      rows: 32,
      name: "xterm-color",
    });

    let transcript = "";
    terminal.onData((chunk) => {
      transcript += chunk;
    });

    await waitForCondition(async () => {
      const text = stripAnsi(transcript);
      return text.includes("DeepLatch v0.1.0") && text.includes("Daemon:") && text.includes("> ");
    }, 15_000, 50);

    terminal.write("/help\r");
    await waitForCondition(async () => stripAnsi(transcript).includes("/start <cmd|service-id> [--id <id>]"), 10_000, 50);

    const exit = new Promise<{ exitCode: number }>((resolve) => terminal.onExit(resolve));
    terminal.write("/exit\r");
    const result = await exit;
    expect(result.exitCode).toBe(0);
  }, 20_000);

  it("auto-starts the daemon for bare deeplatch and renders the status line above the bordered REPL", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-repl-auto-"));
    const socketPath = createSocketPath(dataDir);
    const env = {
      ...process.env,
      DEEPLATCH_DATA_DIR: dataDir,
      DEEPLATCH_SOCKET_PATH: socketPath,
      DEEPLATCH_LOG_LEVEL: "error",
      TERM: "xterm-256color",
    };

    cleanup.push(async () => {
      await runCli(["daemon", "stop"], env);
      await rm(dataDir, { recursive: true, force: true });
    });

    const terminal = pty.spawn(process.execPath, ["dist/cli/index.js"], {
      cwd: process.cwd(),
      env,
      cols: 120,
      rows: 40,
      name: "xterm-color",
    });

    let transcript = "";
    terminal.onData((chunk) => {
      transcript += chunk;
    });

    await waitForCondition(async () => {
      const text = stripAnsi(transcript);
      const statusIndex = text.indexOf("DeepLatch v0.1.0");
      const borderIndex = text.indexOf("╭");
      return statusIndex !== -1
        && borderIndex !== -1
        && statusIndex < borderIndex
        && text.includes("DEEPLATCH v0.1.0")
        && text.includes("Type /help to get started");
    }, 10_000, 50);

    const exit = new Promise<{ exitCode: number }>((resolve) => terminal.onExit(resolve));
    terminal.write("/exit\r");
    const result = await exit;

    const text = stripAnsi(transcript);
    expect(result.exitCode).toBe(0);
    expect(text).toContain("Daemon is still running in background. Use `deeplatch daemon stop` to stop it.");
  }, 20_000);

  it("runs /test end-to-end inside the REPL", async () => {
    const daemon = await startDaemon();
    cleanup.push(daemon.stop);

    const terminal = pty.spawn(process.execPath, ["dist/cli/index.js", "repl"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DEEPLATCH_DATA_DIR: daemon.dataDir,
        DEEPLATCH_SOCKET_PATH: daemon.socketPath,
        DEEPLATCH_LOG_LEVEL: "error",
        TERM: "xterm-256color",
      },
      cols: 120,
      rows: 40,
      name: "xterm-color",
    });

    let transcript = "";
    terminal.onData((chunk) => {
      transcript += chunk;
    });

    await waitForCondition(async () => stripAnsi(transcript).includes("> "), 10_000, 50);

    terminal.write("/test\r");
    await waitForCondition(async () => {
      const text = stripAnsi(transcript);
      return text.includes("[1/5] Pinging daemon...")
        && text.includes("[5/5] Cleaning up...")
        && text.includes("All checks passed. DeepLatch is working correctly.");
    }, 15_000, 50);

    const exit = new Promise<{ exitCode: number }>((resolve) => terminal.onExit(resolve));
    terminal.write("/exit\r");
    const result = await exit;
    expect(result.exitCode).toBe(0);
  }, 25_000);
});
