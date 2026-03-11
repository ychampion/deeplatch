import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "../../src/daemon/session-manager.js";
import { FakePty } from "../helpers/fake-pty.js";

describe("SessionManager", () => {
  let tempDir = "";
  let fakePty: FakePty;
  let manager: SessionManager;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-sm-test-"));
    fakePty = new FakePty();
    manager = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => fakePty,
    });
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  describe("concurrent session limit", () => {
    it("rejects a new session when the running limit is reached", async () => {
      const limitedManager = new SessionManager({
        dataDir: tempDir,
        maxConcurrentSessions: 2,
        ptyFactory: () => new FakePty(),
      });

      await limitedManager.startSession({ id: "s1", command: "echo 1" });
      await limitedManager.startSession({ id: "s2", command: "echo 2" });

      await expect(limitedManager.startSession({ id: "s3", command: "echo 3" })).rejects.toThrow(
        /ERR_MAX_SESSIONS|max concurrent/,
      );
    });

    it("allows a new session once a running session exits", async () => {
      const pty1 = new FakePty();
      const pty2 = new FakePty();
      let callCount = 0;

      const limitedManager = new SessionManager({
        dataDir: tempDir,
        maxConcurrentSessions: 1,
        ptyFactory: () => (callCount++ === 0 ? pty1 : pty2),
      });

      await limitedManager.startSession({ id: "first", command: "echo 1" });
      pty1.emitExit(0);

      await expect(limitedManager.startSession({ id: "second", command: "echo 2" })).resolves.toBeDefined();
    });
  });

  describe("markRunningSessionsLost", () => {
    it("marks running sessions and preserves exited sessions", async () => {
      const runningPty = new FakePty();
      const exitedPty = new FakePty();
      let callCount = 0;

      const isolatedManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => (callCount++ === 0 ? runningPty : exitedPty),
      });

      await isolatedManager.startSession({ id: "running", command: "echo hi" });
      await isolatedManager.startSession({ id: "done", command: "echo done" });
      exitedPty.emitExit(0);

      isolatedManager.markRunningSessionsLost();

      const runningSession = isolatedManager.getSession("running");
      const doneSession = isolatedManager.getSession("done");
      expect(runningSession.status).toBe("lost");
      expect(runningSession.failureReason).toBe("daemon_restart_lost");
      expect(runningSession.endedAt).toBeDefined();
      expect(doneSession.status).toBe("exited");
      expect(doneSession.failureReason).not.toBe("daemon_restart_lost");
    });
  });

  describe("deleteSession", () => {
    it("removes the session record", async () => {
      await manager.startSession({ id: "deletable", command: "echo hi" });
      fakePty.emitExit(0);

      const result = await manager.deleteSession("deletable");
      expect(result.deleted).toBe(true);

      expect(() => manager.getSession("deletable")).toThrow(/ERR_SESSION_NOT_FOUND|not found/);
    });

    it("stops a running session before deleting", async () => {
      await manager.startSession({ id: "running-del", command: "echo hi" });

      await manager.deleteSession("running-del");

      expect(fakePty.killSignals.length).toBeGreaterThan(0);
      expect(() => manager.getSession("running-del")).toThrow(/ERR_SESSION_NOT_FOUND|not found/);
    });

    it("waits for async PTY exit before deleting persisted state", async () => {
      const asyncPty = new AsyncExitFakePty();
      const asyncManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => asyncPty,
      });

      await asyncManager.startSession({ id: "async-delete", command: "echo hi" });
      const sessionDir = path.join(tempDir, "sessions", "async-delete");

      await asyncManager.deleteSession("async-delete");
      await new Promise((resolve) => setTimeout(resolve, 30));

      expect(asyncPty.killSignals.length).toBeGreaterThan(0);
      expect(existsSync(sessionDir)).toBe(false);
    });

    it("keeps snapshot persistence enabled when delete times out", async () => {
      vi.useFakeTimers();
      try {
        const stuckPty = new NeverExitFakePty();
        const timeoutManager = new SessionManager({
          dataDir: tempDir,
          ptyFactory: () => stuckPty,
        });

        await timeoutManager.startSession({ id: "stuck-delete", command: "echo hi" });
        const metadataPath = path.join(tempDir, "sessions", "stuck-delete", "session.json");

        const deletePromise = timeoutManager.deleteSession("stuck-delete").then(
          () => null,
          (error) => error,
        );
        vi.advanceTimersByTime(5_001);
        await Promise.resolve();

        const error = await deletePromise;
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toMatch(/Timed out waiting for session stuck-delete to exit after stop/);

        stuckPty.emitExit(143, 15);
        const metadata = JSON.parse(await readFile(metadataPath, "utf8")) as { status: string; failureReason: string };

        expect(metadata.status).toBe("exited");
        expect(metadata.failureReason).toBe("killed_by_user");
        expect(timeoutManager.getSession("stuck-delete").status).toBe("exited");
      } finally {
        vi.useRealTimers();
      }
    });

    it("removes persisted session files and directory", async () => {
      const sessionDir = path.join(tempDir, "sessions", "persisted-del");

      await manager.startSession({ id: "persisted-del", command: "echo hi" });
      fakePty.emitData("before-delete\n");
      fakePty.emitExit(0);

      expect(existsSync(sessionDir)).toBe(true);

      await manager.deleteSession("persisted-del");

      expect(existsSync(sessionDir)).toBe(false);
    });

    it("tears down convention watchers and closes tracked resources", async () => {
      const repoRoot = path.join(tempDir, "repo");
      const cwd = path.join(repoRoot, "apps", "web");
      const agentsPath = path.join(repoRoot, "AGENTS.md");
      const resourceManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => fakePty,
        resourceRegistryOptions: {
          autoStart: false,
          portDetector: {
            listOpenPorts: async () => [{ pid: 42, port: 8111 }],
          },
          pidTreeResolver: {
            getPidTree: async () => new Set([42]),
          },
        },
      });

      await mkdir(path.join(repoRoot, ".git"), { recursive: true });
      await mkdir(cwd, { recursive: true });
      await writeFile(agentsPath, "# Agents\nInitial conventions\n", "utf8");

      await resourceManager.startSession({ id: "delete-cleanup", command: "echo hi", cwd });
      await resourceManager.pollResources();

      expect(resourceManager.getSession("delete-cleanup").ports).toEqual([8111]);
      expect(((resourceManager as unknown as { conventionWatchers: Map<string, unknown[]> }).conventionWatchers).has("delete-cleanup")).toBe(true);

      await resourceManager.deleteSession("delete-cleanup");

      const closedResource = resourceManager.getResources().find(
        (resource) => resource.sessionId === "delete-cleanup" && resource.port === 8111,
      );

      expect(((resourceManager as unknown as { conventionWatchers: Map<string, unknown[]> }).conventionWatchers).has("delete-cleanup")).toBe(false);
      expect(() => resourceManager.getSession("delete-cleanup")).toThrow(/ERR_SESSION_NOT_FOUND|not found/);
      expect(closedResource).toMatchObject({
        sessionId: "delete-cleanup",
        port: 8111,
        status: "closed",
      });
      expect(closedResource?.closedAt).toBeTypeOf("string");
    });

    it("throws ERR_SESSION_NOT_FOUND for unknown session", async () => {
      await expect(manager.deleteSession("ghost")).rejects.toThrow(/ERR_SESSION_NOT_FOUND|not found/);
    });
  });

  describe("updateSession", () => {
    it("merges new tags into existing ones", async () => {
      await manager.startSession({ id: "patch-tags", command: "echo hi", tags: { env: "prod" } });

      const updated = manager.updateSession("patch-tags", { tags: { version: "1.2.3" } });

      expect(updated.tags).toMatchObject({ env: "prod", version: "1.2.3" });
    });

    it("merges metadata", async () => {
      await manager.startSession({ id: "patch-meta", command: "echo hi" });

      const updated = manager.updateSession("patch-meta", { metadata: { owner: "agent-007" } });

      expect(updated.metadata).toMatchObject({ owner: "agent-007" });
    });

    it("returns runtime details like getSession", async () => {
      const resourceManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => fakePty,
        resourceRegistryOptions: {
          autoStart: false,
          portDetector: {
            listOpenPorts: async () => [{ pid: 42, port: 8111 }],
          },
          pidTreeResolver: {
            getPidTree: async () => new Set([42]),
          },
        },
      });

      await resourceManager.startSession({ id: "patch-runtime", command: "echo hi" });
      await resourceManager.pollResources();

      const updated = resourceManager.updateSession("patch-runtime", { metadata: { owner: "agent-007" } });

      expect(updated.metadata).toMatchObject({ owner: "agent-007" });
      expect(updated.ports).toEqual([8111]);
      expect(updated.diskUsageBytes).toBeGreaterThan(0);
    });
  });

  describe("deleteSession with contracts", () => {
    it("does not recreate deleted session data after async contract verification finishes", async () => {
      const contractManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => fakePty,
        contractRuntimeOptions: {
          httpRequest: async () => {
            await new Promise((resolve) => setTimeout(resolve, 25));
            return { ok: true, status: 200 };
          },
        },
      });

      await contractManager.startSession({
        id: "delete-contract",
        command: "echo hi",
        contract: {
          http_healthy: "http://127.0.0.1:8111/health",
        },
      });

      fakePty.emitExit(0);
      const sessionDir = path.join(tempDir, "sessions", "delete-contract");

      await contractManager.deleteSession("delete-contract");
      await new Promise((resolve) => setTimeout(resolve, 60));

      expect(existsSync(sessionDir)).toBe(false);
      expect(() => contractManager.getSession("delete-contract")).toThrow(/ERR_SESSION_NOT_FOUND|not found/);
    });
  });

  describe("startSession validation", () => {
    it("rejects empty id", async () => {
      await expect(manager.startSession({ id: "", command: "echo hi" })).rejects.toThrow(
        /ERR_INVALID_PARAMS|id is required/,
      );
    });

    it("rejects empty command", async () => {
      await expect(manager.startSession({ id: "bad", command: "" })).rejects.toThrow(
        /ERR_INVALID_PARAMS|command is required/,
      );
    });

    it("rejects duplicate session id", async () => {
      await manager.startSession({ id: "dup", command: "echo hi" });

      await expect(manager.startSession({ id: "dup", command: "echo there" })).rejects.toThrow(
        /ERR_SESSION_EXISTS|already exists/,
      );
    });

    it("rejects path-like session ids", async () => {
      await expect(manager.startSession({ id: "../escape", command: "echo hi" })).rejects.toThrow(
        /ERR_INVALID_PARAMS|session id/,
      );
    });

    it("writes session metadata before PTY spawn", async () => {
      const metadataPath = path.join(tempDir, "sessions", "persist-first", "session.json");
      let metadataExistedAtSpawn = false;

      const prePersistManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => {
          metadataExistedAtSpawn = existsSync(metadataPath);
          return new FakePty();
        },
      });

      await prePersistManager.startSession({ id: "persist-first", command: "echo hi" });

      expect(metadataExistedAtSpawn).toBe(true);
    });
  });

  describe("correlationId", () => {
    it("is stored on the session record", async () => {
      await manager.startSession({ id: "corr", command: "echo hi", correlationId: "trace-abc" });

      const session = manager.getSession("corr");
      expect(session.correlationId).toBe("trace-abc");
    });

    it("is included on emitted events", async () => {
      const events: Array<{ correlationId?: string }> = [];
      manager.on("event", (event) => events.push(event));

      await manager.startSession({ id: "corr-event", command: "echo hi", correlationId: "trace-xyz" });
      fakePty.emitData("line\n");

      expect(events.length).toBeGreaterThan(0);
      expect(events.every((event) => event.correlationId === "trace-xyz")).toBe(true);
    });

    it("is undefined when not provided", async () => {
      await manager.startSession({ id: "no-corr", command: "echo hi" });

      const session = manager.getSession("no-corr");
      expect(session.correlationId).toBeUndefined();
    });
  });

  describe("ansi stripping", () => {
    it("removes PowerShell control sequences from persisted output", async () => {
      await manager.startSession({ id: "ansi-clean", command: "echo hi" });

      fakePty.emitData("\u001b[0Kverified-clean\u001b[0K\u001b[?25l\n\u001b[0K\u001b[?25h\n");

      const output = manager.getOutput({ id: "ansi-clean" });

      expect(output.map((line) => line.line)).toContain("verified-clean");
      expect(output.some((line) => line.line.includes("\u001b"))).toBe(false);
    });
  });

  describe("session summaries", () => {
    it("builds a failure-focused summary with the detected error line", async () => {
      await manager.startSession({ id: "summary-fail", command: "npm run build" });

      fakePty.emitData("building modules\n");
      fakePty.emitData("cannot find module left-pad\n");
      fakePty.emitData("Build failed in 2.1s\n");
      fakePty.emitExit(1);

      const summary = manager.getSessionSummary({ id: "summary-fail" });

      expect(summary.outputLineCount).toBe(3);
      expect(summary.errorLineNumber).toBe(2);
      expect(summary.errorLine).toContain("cannot find module left-pad");
      expect(summary.summary).toContain("failed at line 2");
      expect(summary.tail.map((line) => line.line)).toEqual([
        "building modules",
        "cannot find module left-pad",
        "Build failed in 2.1s",
      ]);
    });
  });

  describe("resource registry", () => {
    it("surfaces detected open ports on session snapshots", async () => {
      const resourceManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => fakePty,
        resourceRegistryOptions: {
          autoStart: false,
          portDetector: {
            listOpenPorts: async () => [{ pid: 42, port: 8111 }],
          },
          pidTreeResolver: {
            getPidTree: async () => new Set([42]),
          },
        },
      });

      await resourceManager.startSession({ id: "with-port", command: "npm run dev" });
      await resourceManager.pollResources();

      expect(resourceManager.getSession("with-port").ports).toEqual([8111]);
      expect((await resourceManager.findResource(8111))?.sessionId).toBe("with-port");
    });
  });

  describe("session chaining", () => {
    it("starts the chained session after a successful exit", async () => {
      const parentPty = new FakePty();
      const childPty = new FakePty();
      let spawnCount = 0;

      const chainedManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => (spawnCount++ === 0 ? parentPty : childPty),
      });

      await chainedManager.startSession({
        id: "install",
        command: "npm install",
        chain: {
          onSuccess: {
            id: "build",
            command: "npm run build",
            correlationId: "trace-chain-child",
          },
        },
      });

      parentPty.emitExit(0);

      const parent = chainedManager.getSession("install");
      const child = chainedManager.getSession("build");

      expect(parent.chain).toMatchObject({
        status: "started",
        childSessionId: "build",
      });
      expect(child.command).toBe("npm run build");
      expect(child.spawnedBySessionId).toBe("install");
      expect(child.correlationId).toBe("trace-chain-child");
    });

    it("records a chain failure when the child session cannot be created", async () => {
      const parentPty = new FakePty();
      const existingPty = new FakePty();
      let spawnCount = 0;

      const chainedManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => (spawnCount++ === 0 ? existingPty : parentPty),
      });

      await chainedManager.startSession({ id: "build", command: "npm run build" });
      await chainedManager.startSession({
        id: "install-conflict",
        command: "npm install",
        chain: {
          onSuccess: {
            id: "build",
            command: "npm run build",
          },
        },
      });

      parentPty.emitExit(0);

      const parent = chainedManager.getSession("install-conflict");
      expect(parent.chain?.status).toBe("failed");
      expect(parent.chain?.error).toMatch(/already exists/i);
    });
  });

  describe("completion contracts", () => {
    it("marks a session contract as verified when all checks pass", async () => {
      const outputFile = path.join(tempDir, "artifact.txt");
      const contractManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => fakePty,
      });

      await contractManager.startSession({
        id: "contract-ok",
        command: "npm run build",
        contract: {
          exit_code: 0,
          file_exists: [outputFile],
          pattern_matched: "compiled successfully",
        },
      });

      fakePty.emitData("compiled successfully\n");
      await writeFile(outputFile, "done", "utf8");
      fakePty.emitExit(0);

      await waitForSessionFlag(async () => contractManager.getSession("contract-ok").contractStatus === "verified");

      const session = contractManager.getSession("contract-ok");
      expect(session.contractStatus).toBe("verified");
      expect(session.failureReason).toBe("none");
      expect(session.contractResults?.every((result) => result.ok)).toBe(true);
    });

    it("resolves relative file_exists paths from the session cwd", async () => {
      const sessionCwd = path.join(tempDir, "workspace", "app");
      const outputFile = path.join(sessionCwd, "artifact.txt");
      const contractManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => fakePty,
      });

      await mkdir(sessionCwd, { recursive: true });
      await contractManager.startSession({
        id: "contract-relative-file",
        command: "npm run build",
        cwd: sessionCwd,
        contract: {
          file_exists: ["artifact.txt"],
        },
      });

      await writeFile(outputFile, "done", "utf8");
      fakePty.emitExit(0);

      await waitForSessionFlag(async () => contractManager.getSession("contract-relative-file").contractStatus === "verified");

      expect(contractManager.getSession("contract-relative-file").contractResults).toContainEqual(
        expect.objectContaining({
          check: "file_exists",
          ok: true,
          details: "artifact.txt",
        }),
      );
    });

    it("runs contract.command with the session cwd", async () => {
      const sessionCwd = path.join(tempDir, "workspace", "command-app");
      const outputFile = path.join(sessionCwd, "artifact.txt");
      const commandRunner = vi.fn(async (_command: string, options: { cwd?: string }) => {
        const resolvedFile = path.resolve(options.cwd ?? process.cwd(), "artifact.txt");
        return existsSync(resolvedFile) ? 0 : 1;
      });
      const contractManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => fakePty,
        contractRuntimeOptions: {
          commandRunner,
        },
      });

      await mkdir(sessionCwd, { recursive: true });
      await writeFile(outputFile, "done", "utf8");
      await contractManager.startSession({
        id: "contract-command-cwd",
        command: "npm run build",
        cwd: sessionCwd,
        contract: {
          command: "test -f artifact.txt",
        },
      });

      fakePty.emitExit(0);

      await waitForSessionFlag(async () => contractManager.getSession("contract-command-cwd").contractStatus === "verified");

      expect(commandRunner).toHaveBeenCalledWith("test -f artifact.txt", expect.objectContaining({ cwd: sessionCwd }));
    });

    it("snapshots omitted cwd for chained contract checks", async () => {
      const parentPty = new FakePty();
      const childPty = new FakePty();
      const parentCwd = path.join(tempDir, "workspace", "parent-app");
      const childSpawnCwd = path.join(tempDir, "workspace", "child-app");
      const wrongCwd = path.join(tempDir, "workspace", "wrong-app");
      const outputFile = path.join(childSpawnCwd, "artifact.txt");
      let spawnCount = 0;
      let currentCwd = childSpawnCwd;
      const commandRunner = vi.fn(async (_command: string, options: { cwd?: string }) => {
        const resolvedFile = path.resolve(options.cwd ?? process.cwd(), "artifact.txt");
        return existsSync(resolvedFile) ? 0 : 1;
      });
      const cwdSpy = vi.spyOn(process, "cwd").mockImplementation(() => currentCwd);
      const contractManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => (spawnCount++ === 0 ? parentPty : childPty),
        contractRuntimeOptions: {
          commandRunner,
        },
      });

      try {
        await mkdir(parentCwd, { recursive: true });
        await mkdir(childSpawnCwd, { recursive: true });
        await mkdir(wrongCwd, { recursive: true });
        await writeFile(outputFile, "done", "utf8");

        await contractManager.startSession({
          id: "chain-parent",
          command: "npm run build",
          cwd: parentCwd,
          chain: {
            onSuccess: {
              id: "chain-child",
              command: "npm run build",
              contract: {
                file_exists: ["artifact.txt"],
                command: "test -f artifact.txt",
              },
            },
          },
        });

        parentPty.emitExit(0);
        currentCwd = wrongCwd;
        childPty.emitExit(0);

        await waitForSessionFlag(async () => contractManager.getSession("chain-child").contractStatus === "verified");

        const child = contractManager.getSession("chain-child");
        expect(child.cwd).toBe(childSpawnCwd);
        expect(child.contractResults?.every((result) => result.ok)).toBe(true);
        expect(commandRunner).toHaveBeenCalledWith("test -f artifact.txt", expect.objectContaining({ cwd: childSpawnCwd }));
      } finally {
        cwdSpy.mockRestore();
      }
    });

    it("retries http_healthy checks before verifying the contract", async () => {
      let attempts = 0;
      const retryManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => fakePty,
        contractRuntimeOptions: {
          httpRequest: async () => {
            attempts += 1;
            return { ok: attempts >= 3, status: attempts >= 3 ? 200 : 503 };
          },
          httpRetryDelayMs: 1,
        },
      });

      await retryManager.startSession({
        id: "contract-http",
        command: "npm run dev",
        contract: {
          http_healthy: "http://127.0.0.1:8111/health",
        },
      });

      fakePty.emitExit(0);
      await waitForSessionFlag(async () => retryManager.getSession("contract-http").contractStatus === "verified");

      expect(retryManager.getSession("contract-http").contractStatus).toBe("verified");
      expect(attempts).toBe(3);
    });
  });

  describe("process-aware context", () => {
    it("detects inferred stderr spikes from consecutive error lines", async () => {
      await manager.startSession({ id: "context-errors", command: "npm run build" });

      fakePty.emitData("Error: first failure\n");
      fakePty.emitData("Error: second failure\n");
      fakePty.emitData("Error: third failure\n");

      const context = manager.getSessionContext({ id: "context-errors" });

      expect(context.incidents.some((incident) => incident.type === "stderr_spike")).toBe(true);
    });

    it("uses the per-session stall threshold override", async () => {
      let nowMs = Date.parse("2026-03-07T10:00:00.000Z");
      const stallManager = new SessionManager({
        dataDir: tempDir,
        ptyFactory: () => fakePty,
        now: () => nowMs,
      });

      await stallManager.startSession({
        id: "stalled",
        command: "npm run dev",
        stallThresholdMs: 1_000,
      });

      nowMs += 1_500;

      const context = stallManager.getSessionContext({ id: "stalled" });
      expect(context.currentBlocker).toContain("stalled");
      expect(context.incidents.some((incident) => incident.type === "stall")).toBe(true);
    });
  });

  describe("session leases", () => {
    it("allows one driver, multiple observers, and blocks non-driver mutations", async () => {
      await manager.startSession({ id: "leased", command: "npm run dev" });

      const driver = manager.acquireSessionLease({ id: "leased", clientId: "agent-a", role: "driver", ttlMs: 60_000 });
      const deniedDriver = manager.acquireSessionLease({ id: "leased", clientId: "agent-b", role: "driver", ttlMs: 60_000 });
      const observer = manager.observeSession({ id: "leased", clientId: "agent-b", ttlMs: 60_000 });

      expect(driver.granted).toBe(true);
      expect(deniedDriver.granted).toBe(false);
      expect(observer.granted).toBe(true);
      expect(manager.getSession("leased").lease?.owner).toBe("agent-a");
      expect(manager.getSession("leased").observers?.map((entry) => entry.owner)).toContain("agent-b");
      expect(() => manager.stopSession("leased", "SIGTERM", "agent-b")).toThrow(/lease/i);

      manager.stopSession("leased", "SIGTERM", "agent-a");
      expect(fakePty.killSignals[0]).toBe("SIGTERM");
    });
  });
});

class AsyncExitFakePty extends FakePty {
  public override kill(signal?: string): void {
    this.killSignals.push(signal);
    setTimeout(() => this.emitExit(143, 15), 10);
  }
}

class NeverExitFakePty extends FakePty {
  public override kill(signal?: string): void {
    this.killSignals.push(signal);
  }
}

async function waitForSessionFlag(check: () => boolean | Promise<boolean>, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error("Timed out waiting for session flag");
}
