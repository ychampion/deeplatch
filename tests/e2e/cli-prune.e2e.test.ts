import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DeepLatchClient } from "../../src/api/client.js";
import { runCli, startDaemon, type DaemonHandle } from "./helpers.js";

describe("deeplatch prune CLI", () => {
  let daemon: DaemonHandle;
  let client: DeepLatchClient;

  beforeAll(async () => {
    daemon = await startDaemon();
    client = new DeepLatchClient(daemon.socketPath);
    await client.connect();
  });

  afterAll(async () => {
    client.disconnect();
    await daemon.stop();
  });

  it("supports dry-run and actual prune for non-running sessions", async () => {
    const env = {
      DEEPLATCH_DATA_DIR: daemon.dataDir,
      DEEPLATCH_SOCKET_PATH: daemon.socketPath,
      DEEPLATCH_LOG_LEVEL: "error",
    };

    await client.startSession({ id: "prune-me", command: process.platform === "win32" ? "Write-Output prune-me" : "echo prune-me" });
    await waitForExit(client, "prune-me", 10_000);

    const dryRun = await runCli(["prune", "--all", "--dry-run"], env);
    expect(dryRun.code).toBe(0);
    expect(dryRun.stdout).toContain("prune-me");
    expect((await client.getSession("prune-me")).status).toBe("exited");

    const list = await runCli(["list"], env);
    expect(list.code).toBe(0);
    expect(list.stdout).toContain("DISK");

    const actual = await runCli(["prune", "--all"], env);
    expect(actual.code).toBe(0);
    expect(actual.stdout).toContain("prune-me");

    await expect(client.getSession("prune-me")).rejects.toThrow(/ERR_SESSION_NOT_FOUND|not found/);
  });
});

async function waitForExit(client: DeepLatchClient, id: string, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const session = await client.getSession(id);
    if (session.status !== "running") {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Session ${id} did not exit within ${timeoutMs}ms`);
}
