import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startDaemon, type DaemonHandle } from "./helpers.js";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function asStructured<T>(result: unknown): T {
  if (typeof result !== "object" || result === null) {
    return {} as T;
  }

  const topLevel = result as Record<string, unknown>;
  return (topLevel.structuredContent ?? {}) as T;
}

describe("MCP Session Memory Sync", () => {
  let daemon: DaemonHandle;
  let transport: StdioClientTransport;
  let client: Client;
  let repoDir = "";

  beforeAll(async () => {
    daemon = await startDaemon();
    repoDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-mcp-memory-"));
    await mkdir(path.join(repoDir, ".git"));
    await writeFile(path.join(repoDir, "AGENTS.md"), "# AGENTS\nUse bun\n", "utf8");

    transport = new StdioClientTransport({
      command: "node",
      args: ["dist/cli/index.js", "mcp"],
      cwd: ROOT_DIR,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
        DEEPLATCH_DATA_DIR: daemon.dataDir,
        DEEPLATCH_SOCKET_PATH: daemon.socketPath,
        DEEPLATCH_LOG_LEVEL: "error",
      },
      stderr: "pipe",
    });

    client = new Client({ name: "deeplatch-memory-e2e-client", version: "1.0.0" });
    await client.connect(transport);
  }, 40_000);

  afterAll(async () => {
    await transport.close().catch(() => undefined);
    await daemon.stop();
    if (repoDir) {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  it("returns conventions in start_session and get_conventions", async () => {
    const sessionId = `memory-${Date.now()}`;

    const startResult = await client.callTool(
      {
        name: "start_session",
        arguments: {
          id: sessionId,
          command: process.platform === "win32" ? "Write-Output ok" : "echo ok",
          cwd: repoDir,
        },
      },
      CallToolResultSchema,
    );

    const startStructured = asStructured<{ conventions?: string; conventionSources?: Array<{ source: string }> }>(startResult);
    expect(startStructured.conventions).toContain("Use bun");
    expect(startStructured.conventionSources?.map((entry) => entry.source)).toEqual(["AGENTS.md"]);

    const conventionsResult = await client.callTool(
      {
        name: "get_conventions",
        arguments: { session_id: sessionId },
      },
      CallToolResultSchema,
    );

    const conventionsStructured = asStructured<{ conventions?: string; sources?: Array<{ source: string }> }>(conventionsResult);
    expect(conventionsStructured.conventions).toContain("Use bun");
    expect(conventionsStructured.sources?.map((entry) => entry.source)).toEqual(["AGENTS.md"]);
  });
});
