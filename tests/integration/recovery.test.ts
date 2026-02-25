import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventLog } from "../../src/daemon/event-log.js";
import { SessionManager } from "../../src/daemon/session-manager.js";
import { SESSION_DIR_NAME } from "../../src/shared/constants.js";
import { FakePty } from "../helpers/fake-pty.js";

describe("SessionManager restart recovery", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-recovery-"));
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("recovers running sessions as lost and appends daemon_restart_lost status", async () => {
    const writerPty = new FakePty();
    const managerBeforeRestart = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => writerPty,
    });

    await managerBeforeRestart.startSession({
      id: "recover-me",
      command: "echo hello",
    });
    writerPty.emitData("still running before crash\n");

    const metadataPath = path.join(tempDir, SESSION_DIR_NAME, "recover-me", "session.json");
    const metadataBefore = JSON.parse(await readFile(metadataPath, "utf8")) as { status: string };
    expect(metadataBefore.status).toBe("running");

    const managerAfterRestart = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => new FakePty(),
    });
    managerAfterRestart.bootstrapFromDisk();

    const recovered = managerAfterRestart.getSession("recover-me");
    expect(recovered.status).toBe("lost");
    expect(recovered.failureReason).toBe("daemon_restart_lost");
    expect(recovered.endedAt).toBeTypeOf("string");

    const output = managerAfterRestart.getOutput({ id: "recover-me", count: 100 });
    expect(output.some((line) => line.line.includes("still running before crash"))).toBe(true);

    const metadataAfter = JSON.parse(await readFile(metadataPath, "utf8")) as { status: string; failureReason: string };
    expect(metadataAfter.status).toBe("lost");
    expect(metadataAfter.failureReason).toBe("daemon_restart_lost");

    const events = await new EventLog("recover-me", tempDir).readAll();
    expect(events.some((event) => event.type === "status" && event.reason === "daemon_restart_lost")).toBe(true);
  });

  it("persists stop/kill state transitions to session.json", async () => {
    const fakePty = new FakePty();
    const manager = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => fakePty,
    });

    await manager.startSession({
      id: "stop-me",
      command: "echo hello",
    });

    manager.stopSession("stop-me");

    const metadataPath = path.join(tempDir, SESSION_DIR_NAME, "stop-me", "session.json");
    const metadata = JSON.parse(await readFile(metadataPath, "utf8")) as {
      status: string;
      failureReason: string;
    };

    expect(metadata.status).toBe("exited");
    expect(metadata.failureReason).toBe("killed_by_user");
  });

  it("writes audit.jsonl for start/stop/kill/delete actions", async () => {
    const fakePty = new FakePty();
    const manager = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => fakePty,
    });

    await manager.startSession({
      id: "audit-stop",
      command: "echo stop",
    });
    manager.stopSession("audit-stop");

    await manager.startSession({
      id: "audit-kill",
      command: "echo kill",
    });
    manager.stopSession("audit-kill", "SIGKILL");

    await manager.startSession({
      id: "audit-delete",
      command: "echo delete",
    });
    await manager.deleteSession("audit-delete");

    const auditPath = path.join(tempDir, "audit.jsonl");
    const lines = (await readFile(auditPath, "utf8"))
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { action: string });

    expect(lines.some((entry) => entry.action === "start")).toBe(true);
    expect(lines.some((entry) => entry.action === "stop")).toBe(true);
    expect(lines.some((entry) => entry.action === "kill")).toBe(true);
    expect(lines.some((entry) => entry.action === "delete")).toBe(true);
  });
});
