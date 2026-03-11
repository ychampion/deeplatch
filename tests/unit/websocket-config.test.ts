import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveWebSocketConfig } from "../../src/mcp/websocket-config.js";

describe("resolveWebSocketConfig", () => {
  const originalDataDir = process.env.DEEPLATCH_DATA_DIR;
  const originalHost = process.env.DEEPLATCH_WS_HOST;
  const originalPort = process.env.DEEPLATCH_WS_PORT;
  const originalPath = process.env.DEEPLATCH_WS_PATH;
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-ws-config-"));
    process.env.DEEPLATCH_DATA_DIR = tempDir;
    delete process.env.DEEPLATCH_WS_HOST;
    delete process.env.DEEPLATCH_WS_PORT;
    delete process.env.DEEPLATCH_WS_PATH;
  });

  afterEach(async () => {
    if (originalDataDir === undefined) delete process.env.DEEPLATCH_DATA_DIR; else process.env.DEEPLATCH_DATA_DIR = originalDataDir;
    if (originalHost === undefined) delete process.env.DEEPLATCH_WS_HOST; else process.env.DEEPLATCH_WS_HOST = originalHost;
    if (originalPort === undefined) delete process.env.DEEPLATCH_WS_PORT; else process.env.DEEPLATCH_WS_PORT = originalPort;
    if (originalPath === undefined) delete process.env.DEEPLATCH_WS_PATH; else process.env.DEEPLATCH_WS_PATH = originalPath;
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("uses config.json values when present", async () => {
    await writeFile(
      path.join(tempDir, "config.json"),
      JSON.stringify({ websocket: { host: "0.0.0.0", port: 9999, path: "/custom" } }),
      "utf8",
    );

    expect(resolveWebSocketConfig()).toEqual({ host: "0.0.0.0", port: 9999, path: "/custom" });
  });

  it("prefers environment variables over config.json", async () => {
    await writeFile(
      path.join(tempDir, "config.json"),
      JSON.stringify({ websocket: { host: "0.0.0.0", port: 9999, path: "/custom" } }),
      "utf8",
    );

    process.env.DEEPLATCH_WS_HOST = "127.0.0.2";
    process.env.DEEPLATCH_WS_PORT = "7777";
    process.env.DEEPLATCH_WS_PATH = "/env";

    expect(resolveWebSocketConfig()).toEqual({ host: "127.0.0.2", port: 7777, path: "/env" });
  });
});
