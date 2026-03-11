import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runNodePtyScenario, startDaemon, waitForCondition } from "./helpers.js";

describe("REPL project bootstrap", () => {
  const cleanup: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanup.length > 0) {
      await cleanup.pop()?.();
    }
  });

  it("bootstraps .deeplatch/config.json and AGENTS.md via /init", async () => {
    const daemon = await startDaemon();
    cleanup.push(daemon.stop);

    const repoDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-repl-init-"));
    cleanup.push(async () => {
      await rm(repoDir, { recursive: true, force: true });
    });

    await mkdir(path.join(repoDir, ".git"), { recursive: true });
    await writeFile(path.join(repoDir, "package.json"), JSON.stringify({ scripts: { dev: "vite", build: "tsup" } }, null, 2), "utf8");
    await writeFile(path.join(repoDir, "docker-compose.yml"), "services:\n  postgres:\n    image: postgres:16\n", "utf8");

    const result = await runNodePtyScenario({
      args: [path.join(process.cwd(), "dist/cli/index.js")],
      cwd: repoDir,
      envOverrides: {
        DEEPLATCH_DATA_DIR: daemon.dataDir,
        DEEPLATCH_SOCKET_PATH: daemon.socketPath,
        DEEPLATCH_LOG_LEVEL: "error",
        TERM: "xterm-256color",
      },
      steps: [
        { waitFor: ["> "], timeoutMs: 10_000 },
        { send: "/init\r" },
        { waitFor: ["DeepLatch project bootstrap complete.", "Project types: Node.js, Docker Compose", "dev-server", "db"], timeoutMs: 10_000 },
        { send: "/exit\r" },
      ],
      expectExit: true,
      exitTimeoutMs: 5_000,
    });

    const agentsContent = await readFile(path.join(repoDir, "AGENTS.md"), "utf8");
    const configContent = JSON.parse(await readFile(path.join(repoDir, ".deeplatch", "config.json"), "utf8")) as { services: Array<{ id: string }> };

    expect(result.exitCode).toBe(0);
    expect(agentsContent).toContain("DeepLatch Instructions");
    expect(agentsContent).toContain("dev-server");
    expect(configContent.services.map((service) => service.id)).toEqual(expect.arrayContaining(["dev-server", "db"]));
  }, 35_000);
});
