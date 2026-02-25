import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_SEND_INPUT_BYTES } from "../../src/shared/constants.js";
import { EventLog } from "../../src/daemon/event-log.js";
import { SessionRuntime } from "../../src/daemon/session.js";
import { FakePty } from "../helpers/fake-pty.js";

describe("SessionRuntime guardrails", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-test-"));
    vi.useFakeTimers();
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("fires no_output_timeout when no stdout/stderr arrives", () => {
    const fakePty = new FakePty();
    const events: Array<{ type: string; reason?: string }> = [];

    const session = new SessionRuntime({
      id: "timeout-case",
      command: "echo hello",
      noOutputTimeoutMs: 1_000,
      eventLog: new EventLog("timeout-case", tempDir),
      ptyFactory: () => fakePty,
    });

    session.onEvent((event) => {
      events.push({ type: event.type, reason: event.reason });
    });

    vi.advanceTimersByTime(1_001);

    const snapshot = session.getSnapshot();
    expect(fakePty.killSignals.length).toBe(1);
    expect(snapshot.failureReason).toBe("no_output_timeout");
    expect(events.some((event) => event.type === "status" && event.reason === "no_output_timeout")).toBe(true);
  });

  it("does not fire no_output_timeout while output continues", () => {
    const fakePty = new FakePty();

    new SessionRuntime({
      id: "active-output",
      command: "echo hello",
      noOutputTimeoutMs: 1_000,
      eventLog: new EventLog("active-output", tempDir),
      ptyFactory: () => fakePty,
    });

    for (let index = 0; index < 3; index += 1) {
      vi.advanceTimersByTime(900);
      fakePty.emitData(`line-${index}\n`);
    }

    expect(fakePty.killSignals.length).toBe(0);
  });

  it("keeps no_output_timeout disabled for 0", () => {
    const fakePty = new FakePty();

    new SessionRuntime({
      id: "timeout-disabled",
      command: "echo hello",
      noOutputTimeoutMs: 0,
      eventLog: new EventLog("timeout-disabled", tempDir),
      ptyFactory: () => fakePty,
    });

    vi.advanceTimersByTime(120_000);
    expect(fakePty.killSignals.length).toBe(0);
  });

  it("rejects send_input payloads larger than 64KB", () => {
    const fakePty = new FakePty();

    const session = new SessionRuntime({
      id: "size-cap",
      command: "echo hello",
      noOutputTimeoutMs: 0,
      eventLog: new EventLog("size-cap", tempDir),
      ptyFactory: () => fakePty,
    });

    const oversized = "x".repeat(MAX_SEND_INPUT_BYTES + 1);

    expect(() => session.sendInput(oversized)).toThrowError(/ERR_POLICY_DENIED|exceeds/);
  });

  it("enforces send_input rate and recovers after 1s window", () => {
    const fakePty = new FakePty();

    const session = new SessionRuntime({
      id: "rate-cap",
      command: "echo hello",
      noOutputTimeoutMs: 0,
      eventLog: new EventLog("rate-cap", tempDir),
      ptyFactory: () => fakePty,
    });

    for (let index = 0; index < 100; index += 1) {
      session.sendInput("a");
    }

    expect(() => session.sendInput("a")).toThrowError(/rate exceeded|ERR_POLICY_DENIED/);

    vi.advanceTimersByTime(1_001);

    expect(() => session.sendInput("a")).not.toThrow();
  });
});
