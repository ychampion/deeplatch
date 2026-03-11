import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ResourceRegistry } from "../../src/daemon/resource-registry.js";

describe("ResourceRegistry", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-resources-"));
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("tracks open ports for a running session and persists them", async () => {
    const registry = new ResourceRegistry({
      dataDir: tempDir,
      autoStart: false,
      portDetector: {
        listOpenPorts: async () => [{ pid: 321, port: 8111 }],
      },
      pidTreeResolver: {
        getPidTree: async () => new Set([321]),
      },
      now: () => Date.parse("2026-03-07T10:00:00.000Z"),
    });

    registry.trackSession({ id: "dev-server", command: "npm run dev", pid: 321, status: "running" });
    await registry.pollNow();

    expect(registry.getResources()).toMatchObject([
      {
        sessionId: "dev-server",
        command: "npm run dev",
        pid: 321,
        port: 8111,
        status: "open",
      },
    ]);
    expect(registry.findResource(8111)?.sessionId).toBe("dev-server");

    const persisted = JSON.parse(await readFile(path.join(tempDir, "resources.json"), "utf8")) as Array<{ port: number }>;
    expect(persisted[0]?.port).toBe(8111);
  });

  it("marks resources closed when a tracked session ends", async () => {
    const registry = new ResourceRegistry({
      dataDir: tempDir,
      autoStart: false,
      portDetector: {
        listOpenPorts: async () => [{ pid: 999, port: 4555 }],
      },
      pidTreeResolver: {
        getPidTree: async () => new Set([999]),
      },
      now: () => Date.parse("2026-03-07T10:00:00.000Z"),
    });

    registry.trackSession({ id: "api", command: "npm run api", pid: 999, status: "running" });
    await registry.pollNow();

    registry.markSessionEnded("api", "2026-03-07T10:01:00.000Z");

    const resource = registry.findResource(4555, { includeClosed: true });
    expect(resource).toMatchObject({
      sessionId: "api",
      port: 4555,
      status: "closed",
      closedAt: "2026-03-07T10:01:00.000Z",
    });
    expect(registry.findResource(4555)).toBeNull();
  });

  it("matches Windows-owned ports through process ancestry when PTY pid does not equal the listening pid", async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });

    try {
      const registry = new ResourceRegistry({
        dataDir: tempDir,
        autoStart: false,
        portDetector: {
          listOpenPorts: async () => [{ pid: 4242, port: 8111 }],
        },
        pidTreeResolver: {
          getPidTree: async () => new Set([9999]),
          getProcessAncestry: async () => [
            { pid: 4242, parentPid: 3131, commandLine: 'node "C:\\repo\\dev-server.js"' },
            { pid: 3131, parentPid: 2020, commandLine: 'powershell.exe -NoProfile -Command node "C:\\repo\\dev-server.js"' },
          ],
        },
      });

      registry.trackSession({ id: "dev-server", command: 'node "C:\\repo\\dev-server.js"', pid: 9999, status: "running" });
      await registry.pollNow({ useAncestryFallback: true, targetPort: 8111 });

      expect(registry.findResource(8111)).toMatchObject({
        sessionId: "dev-server",
        pid: 4242,
        port: 8111,
        status: "open",
      });
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });
});
