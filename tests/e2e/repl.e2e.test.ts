import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCli, runNodePtyScenario, startDaemon, waitForCondition } from "./helpers.js";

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

    const result = await runNodePtyScenario({
      args: ["dist/cli/index.js", "repl"],
      envOverrides: {
        DEEPLATCH_DATA_DIR: daemon.dataDir,
        DEEPLATCH_SOCKET_PATH: daemon.socketPath,
        DEEPLATCH_LOG_LEVEL: "error",
        TERM: "xterm-256color",
      },
      steps: [
        { waitFor: ["DeepLatch v0.1.0", "Daemon:", "> "], timeoutMs: 15_000 },
        { send: "/help\r" },
        { waitFor: ["/start <cmd|service-id> [--id <id>]"], timeoutMs: 10_000 },
        { send: "/exit\r" },
      ],
      expectExit: true,
      exitTimeoutMs: 5_000,
    });

    expect(result.exitCode).toBe(0);
  }, 35_000);

  it("auto-starts the daemon for bare deeplatch and renders the status line above the bordered REPL", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-repl-auto-"));
    const socketPath = createSocketPath(dataDir);
    const env = {
      DEEPLATCH_DATA_DIR: dataDir,
      DEEPLATCH_SOCKET_PATH: socketPath,
      DEEPLATCH_LOG_LEVEL: "error",
      TERM: "xterm-256color",
    };

    cleanup.push(async () => {
      await runCli(["daemon", "stop"], env);
      await rm(dataDir, { recursive: true, force: true });
    });

    const result = await runNodePtyScenario({
      args: ["dist/cli/index.js"],
      envOverrides: env,
      steps: [
        { waitFor: ["DeepLatch v0.1.0", "DEEPLATCH v0.1.0", "Type /help to get started", "╭"], timeoutMs: 10_000 },
        { send: "/exit\r" },
      ],
      expectExit: true,
      exitTimeoutMs: 5_000,
    });

    const statusIndex = result.transcript.indexOf("DeepLatch v0.1.0");
    const borderIndex = result.transcript.indexOf("╭");
    expect(result.exitCode).toBe(0);
    expect(statusIndex).toBeGreaterThanOrEqual(0);
    expect(borderIndex).toBeGreaterThanOrEqual(0);
    expect(statusIndex).toBeLessThan(borderIndex);
    expect(result.transcript).toContain("Daemon is still running in background. Use `deeplatch daemon stop` to stop it.");
  }, 35_000);

  it("runs /test end-to-end inside the REPL", async () => {
    const daemon = await startDaemon();
    cleanup.push(daemon.stop);

    const result = await runNodePtyScenario({
      args: ["dist/cli/index.js", "repl"],
      envOverrides: {
        DEEPLATCH_DATA_DIR: daemon.dataDir,
        DEEPLATCH_SOCKET_PATH: daemon.socketPath,
        DEEPLATCH_LOG_LEVEL: "error",
        TERM: "xterm-256color",
      },
      steps: [
        { waitFor: ["> "], timeoutMs: 10_000 },
        { send: "/test\r" },
        { waitFor: ["[1/5] Pinging daemon...", "[5/5] Cleaning up...", "All checks passed. DeepLatch is working correctly."], timeoutMs: 15_000 },
        { send: "/exit\r" },
      ],
      expectExit: true,
      exitTimeoutMs: 5_000,
    });

    expect(result.exitCode).toBe(0);
  }, 40_000);
});
