import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../../src/daemon/session-manager.js";
import { FakePty } from "../helpers/fake-pty.js";

describe("convention watcher integration", () => {
  let tempDir = "";
  let fakePty: FakePty;
  let manager: SessionManager;
  let repoRoot = "";
  let nestedDir = "";
  let agentsPath = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-convention-watch-"));
    repoRoot = path.join(tempDir, "repo");
    nestedDir = path.join(repoRoot, "apps", "web");
    agentsPath = path.join(repoRoot, "AGENTS.md");

    await mkdir(path.join(repoRoot, ".git"), { recursive: true });
    await mkdir(nestedDir, { recursive: true });
    await writeFile(agentsPath, "# Agents\nInitial conventions\n", "utf8");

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

  it("surfaces convention_updated incidents until conventions are acknowledged", async () => {
    await manager.startSession({
      id: "watch-conventions",
      command: "echo hi",
      cwd: nestedDir,
    });

    await writeFile(agentsPath, "# Agents\nUpdated conventions\n", "utf8");

    await waitFor(async () => {
      const context = manager.getSessionContext({ id: "watch-conventions" });
      return context.incidents.some((incident) => incident.type === "convention_updated");
    }, 5_000);

    const blockedContext = manager.getSessionContext({ id: "watch-conventions" });
    expect(blockedContext.currentBlocker).toContain("AGENTS.md updated");
    expect(blockedContext.incidents.some((incident) => incident.type === "convention_updated")).toBe(true);

    const refreshed = manager.getConventions("watch-conventions");
    expect(refreshed.conventions).toContain("Updated conventions");

    await waitFor(async () => manager.getSessionContext({ id: "watch-conventions" }).currentBlocker === null, 5_000);
  });
});

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error(`Condition not met within ${timeoutMs}ms`);
}
