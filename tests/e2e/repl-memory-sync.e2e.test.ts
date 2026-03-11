import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pty from "node-pty";
import { startDaemon, waitForCondition } from "./helpers.js";

function stripAnsi(value: string): string {
  return value.replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "");
}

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

    const terminal = pty.spawn(process.execPath, [path.join(process.cwd(), "dist/cli/index.js")], {
      cwd: repoDir,
      env: {
        ...process.env,
        DEEPLATCH_DATA_DIR: daemon.dataDir,
        DEEPLATCH_SOCKET_PATH: daemon.socketPath,
        DEEPLATCH_LOG_LEVEL: "error",
        TERM: "xterm-256color",
      },
      cols: 120,
      rows: 32,
      name: "xterm-color",
    });

    let transcript = "";
    terminal.onData((chunk) => {
      transcript += chunk;
    });

    await waitForCondition(async () => stripAnsi(transcript).includes("> "), 10_000, 50);

    terminal.write("/init\r");
    await waitForCondition(async () => {
      const text = stripAnsi(transcript);
      return text.includes("DeepLatch project bootstrap complete.")
        && text.includes("Project types: Node.js, Docker Compose")
        && text.includes("dev-server")
        && text.includes("db");
    }, 10_000, 50);

    const agentsContent = await readFile(path.join(repoDir, "AGENTS.md"), "utf8");
    const configContent = JSON.parse(await readFile(path.join(repoDir, ".deeplatch", "config.json"), "utf8")) as { services: Array<{ id: string }> };

    expect(agentsContent).toContain("DeepLatch Instructions");
    expect(agentsContent).toContain("dev-server");
    expect(configContent.services.map((service) => service.id)).toEqual(expect.arrayContaining(["dev-server", "db"]));

    const exit = new Promise<{ exitCode: number }>((resolve) => terminal.onExit(resolve));
    terminal.write("/exit\r");
    const result = await exit;
    expect(result.exitCode).toBe(0);
  }, 25_000);
});
