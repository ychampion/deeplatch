import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "../../src/daemon/session-manager.js";
import { FakePty } from "../helpers/fake-pty.js";

describe("SessionManager waitFor", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-test-"));
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("matches from buffered output", async () => {
    const fakePty = new FakePty();
    const manager = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => fakePty,
    });

    await manager.startSession({ id: "buffered", command: "echo hi" });
    fakePty.emitData("ready now\n");

    const result = await manager.waitFor({ id: "buffered", pattern: "ready" });

    expect(result.matched).toBe(true);
    expect(result.line).toContain("ready");
    expect(result.sequence).toBeTypeOf("number");
  });

  it("matches from event log when line is no longer buffered", async () => {
    const fakePty = new FakePty();
    const manager = new SessionManager({
      dataDir: tempDir,
      outputBufferSize: 1,
      ptyFactory: () => fakePty,
    });

    await manager.startSession({ id: "event-log", command: "echo hi" });
    fakePty.emitData("first-line\n");
    fakePty.emitData("second-line\n");

    await new Promise((resolve) => setTimeout(resolve, 10));

    const result = await manager.waitFor({ id: "event-log", pattern: "first-line", timeoutMs: 200 });

    expect(result.matched).toBe(true);
    expect(result.line).toContain("first-line");
  });

  it("matches from live stream output", async () => {
    const fakePty = new FakePty();
    const manager = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => fakePty,
    });

    await manager.startSession({ id: "live", command: "echo hi" });

    const resultPromise = manager.waitFor({ id: "live", pattern: "done", timeoutMs: 1_000 });

    setTimeout(() => {
      fakePty.emitData("done\n");
    }, 25);

    const result = await resultPromise;

    expect(result.matched).toBe(true);
    expect(result.line).toContain("done");
  });

  it("returns matched=false when wait_for times out", async () => {
    const fakePty = new FakePty();
    const manager = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => fakePty,
    });

    await manager.startSession({ id: "timeout", command: "echo hi" });

    const result = await manager.waitFor({ id: "timeout", pattern: "never-happens", timeoutMs: 30 });

    expect(result.matched).toBe(false);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(30);
  });

  it("records no_output_timeout in snapshot when session stalls", async () => {
    vi.useFakeTimers();
    const fakePty = new FakePty();
    const manager = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => fakePty,
    });

    await manager.startSession({
      id: "stall",
      command: "echo hi",
      noOutputTimeoutMs: 1_000,
    });

    vi.advanceTimersByTime(1_001);

    const session = manager.getSession("stall");
    expect(session.failureReason).toBe("no_output_timeout");
  });
});
