import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../../src/daemon/session-manager.js";
import { SESSION_RETENTION_MS } from "../../src/shared/constants.js";
import { FakePty } from "../helpers/fake-pty.js";

describe("SessionManager pruning and disk usage", () => {
  let tempDir = "";
  let nowMs = Date.now();

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-prune-"));
    nowMs = Date.now();
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("reports disk usage per session in system.snapshot", async () => {
    const fakePty = new FakePty();
    const manager = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => fakePty,
      now: () => nowMs,
    });

    await manager.startSession({ id: "disky", command: "echo hi" });
    fakePty.emitData("bytes-on-disk\n");
    fakePty.emitExit(0);

    const snapshot = manager.getSnapshot();
    const session = snapshot.sessions.find((entry) => entry.id === "disky");

    expect(session?.diskUsageBytes).toBeGreaterThan(0);
  });

  it("supports dry-run and actual pruning for expired non-running sessions", async () => {
    const fakePty = new FakePty();
    const manager = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => fakePty,
      now: () => nowMs,
    });

    await manager.startSession({ id: "expired", command: "echo hi" });
    fakePty.emitData("soon pruned\n");
    fakePty.emitExit(0);

    nowMs += SESSION_RETENTION_MS + 1;

    const dryRun = await manager.pruneSessions({ dryRun: true });
    expect(dryRun.deletedSessions).toContain("expired");
    expect(dryRun.bytesFreed).toBeGreaterThan(0);
    expect(manager.getSession("expired").id).toBe("expired");

    const actual = await manager.pruneSessions();
    expect(actual.deletedSessions).toContain("expired");
    expect(() => manager.getSession("expired")).toThrow(/ERR_SESSION_NOT_FOUND|not found/);
    expect(existsSync(path.join(tempDir, "sessions", "expired"))).toBe(false);
  });
});
