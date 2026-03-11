import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverConventions } from "../../src/shared/conventions.js";

describe("discoverConventions", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-conventions-"));
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("discovers convention files by priority while walking to the git root", async () => {
    await mkdir(path.join(tempDir, ".git"));
    await mkdir(path.join(tempDir, ".deeplatch"));
    await mkdir(path.join(tempDir, "apps", "web"), { recursive: true });
    await writeFile(path.join(tempDir, ".deeplatch", "conventions.md"), "# DeepLatch\nUse bun\n", "utf8");
    await writeFile(path.join(tempDir, "AGENTS.md"), "# Agents\nKeep logs short\n", "utf8");

    const discovered = await discoverConventions(path.join(tempDir, "apps", "web"));

    expect(discovered.merged).toContain("Use bun");
    expect(discovered.merged).toContain("Keep logs short");
    expect(discovered.sources.map((entry) => entry.source)).toEqual([
      ".deeplatch/conventions.md",
      "AGENTS.md",
    ]);
  });

  it("silently skips missing convention files and returns empty discovery when none exist", async () => {
    await mkdir(path.join(tempDir, ".git"));
    await mkdir(path.join(tempDir, "packages", "api"), { recursive: true });

    const discovered = await discoverConventions(path.join(tempDir, "packages", "api"));

    expect(discovered.merged).toBe("");
    expect(discovered.sources).toEqual([]);
  });
});
