import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../../src/daemon/session-manager.js";
import { FakePty } from "../helpers/fake-pty.js";

describe("SessionManager session memory sync", () => {
  let tempDir = "";
  let fakePty: FakePty;
  let manager: SessionManager;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-memory-sync-"));
    fakePty = new FakePty();
    manager = new SessionManager({
      dataDir: path.join(tempDir, "data"),
      ptyFactory: () => fakePty,
    });
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("loads discovered conventions into session state when files exist", async () => {
    await mkdir(path.join(tempDir, ".git"));
    await mkdir(path.join(tempDir, "apps", "web"), { recursive: true });
    await writeFile(path.join(tempDir, "AGENTS.md"), "# Agents\nKeep logs short\n", "utf8");

    await manager.startSession({
      id: "with-conventions",
      command: "echo hi",
      cwd: path.join(tempDir, "apps", "web"),
    });

    const conventions = manager.getConventions("with-conventions");
    const context = manager.getSessionContext({ id: "with-conventions" });

    expect(conventions.conventions).toContain("Keep logs short");
    expect(conventions.sources.map((entry) => entry.source)).toEqual(["AGENTS.md"]);
    expect(context.conventionsLoaded).toBe(true);
    expect(context.conventionSources).toEqual(["AGENTS.md"]);
  });

  it("skips discovery entirely when manual conventions are provided", async () => {
    await mkdir(path.join(tempDir, ".git"));
    await mkdir(path.join(tempDir, "apps", "api"), { recursive: true });
    await writeFile(path.join(tempDir, "AGENTS.md"), "# Agents\nDo not use npm\n", "utf8");

    await manager.startSession({
      id: "manual-conventions",
      command: "echo hi",
      cwd: path.join(tempDir, "apps", "api"),
      conventions: "Manual instructions only",
    });

    const conventions = manager.getConventions("manual-conventions");

    expect(conventions.conventions).toBe("Manual instructions only");
    expect(conventions.sources).toEqual([]);
  });

  it("runs normally when no convention file exists", async () => {
    await mkdir(path.join(tempDir, ".git"));
    await mkdir(path.join(tempDir, "packages", "worker"), { recursive: true });

    const session = await manager.startSession({
      id: "no-conventions",
      command: "echo hi",
      cwd: path.join(tempDir, "packages", "worker"),
    });

    const conventions = manager.getConventions("no-conventions");
    const context = manager.getSessionContext({ id: "no-conventions" });

    expect(session.status).toBe("running");
    expect(conventions.conventions).toBe("");
    expect(conventions.sources).toEqual([]);
    expect(context.conventionsLoaded).toBe(false);
    expect(context.conventionSources).toEqual([]);
  });
});
