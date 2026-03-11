import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../../src/daemon/session-manager.js";
import { FakePty } from "../helpers/fake-pty.js";

describe("Session Memory Sync", () => {
  let tempDir = "";
  let fakePty: FakePty;
  let manager: SessionManager;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-memory-sync-"));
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

  it("runs normally when no convention files exist", async () => {
    const cwd = path.join(tempDir, "repo", "apps", "web");
    await mkdir(cwd, { recursive: true });
    await mkdir(path.join(tempDir, "repo", ".git"), { recursive: true });

    await manager.startSession({ id: "no-conventions", command: "echo ok", cwd });

    const context = manager.getSessionContext({ id: "no-conventions" });
    expect(context.conventionsLoaded).toBe(false);
    expect(context.conventionSources).toEqual([]);
  });

  it("discovers conventions, reports updates, and clears the blocker after getConventions", async () => {
    const rootDir = path.join(tempDir, "repo");
    const cwd = path.join(rootDir, "apps", "web");
    const agentsPath = path.join(rootDir, "AGENTS.md");

    await mkdir(path.join(rootDir, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(agentsPath, "# AGENTS\nUse bun\n", "utf8");

    await manager.startSession({ id: "with-conventions", command: "echo ok", cwd });

    const initialContext = manager.getSessionContext({ id: "with-conventions" });
    expect(initialContext.conventionsLoaded).toBe(true);
    expect(initialContext.conventionSources).toEqual(["AGENTS.md"]);

    await writeFile(agentsPath, "# AGENTS\nUse bun\nKeep logs short\n", "utf8");

    await waitFor(async () => {
      const context = manager.getSessionContext({ id: "with-conventions" });
      return context.incidents.some((incident) => incident.type === "convention_updated");
    });

    const updatedContext = manager.getSessionContext({ id: "with-conventions" });
    expect(updatedContext.currentBlocker).toContain("re-read conventions before continuing");
    expect(updatedContext.incidents.some((incident) => incident.type === "convention_updated" && incident.source === "AGENTS.md")).toBe(true);

    const conventions = manager.getConventions("with-conventions");
    expect(conventions.conventions).toContain("Keep logs short");
    expect(conventions.sources.map((entry) => entry.source)).toEqual(["AGENTS.md"]);

    const acknowledgedContext = manager.getSessionContext({ id: "with-conventions" });
    expect(acknowledgedContext.currentBlocker).toBeNull();
  });
});

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error("Timed out waiting for convention watcher update");
}
