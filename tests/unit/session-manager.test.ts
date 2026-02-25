import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
});
