import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../../src/daemon/session-manager.js";
import { FakePty } from "../helpers/fake-pty.js";

describe("SessionRuntime signal conversion", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-signal-"));
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("stores numeric PTY exit signals as POSIX signal names", async () => {
    const fakePty = new FakePty();
    const manager = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => fakePty,
    });

    await manager.startSession({ id: "sigterm-session", command: "echo hi" });
    fakePty.emitExit(143, 15);

    const session = manager.getSession("sigterm-session");

    expect(session.signal).toBe("SIGTERM");
    expect(session.failureReason).toBe("signal_terminated");
  });
});
