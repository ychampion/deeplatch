import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DeepLatchClient } from "../../src/api/client.js";
import { IpcServer } from "../../src/daemon/ipc-server.js";
import { SessionManager } from "../../src/daemon/session-manager.js";
import { FakePty } from "../helpers/fake-pty.js";

describe("DeepLatchClient subscribe", () => {
  let tempDir = "";
  let socketPath = "";
  let fakePty: FakePty;
  let manager: SessionManager;
  let server: IpcServer;
  let client: DeepLatchClient;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-client-subscribe-"));
    socketPath =
      process.platform === "win32"
        ? `\\\\?\\pipe\\deeplatch-client-subscribe-${process.pid}-${Date.now()}`
        : path.join(tempDir, "deeplatch.sock");

    fakePty = new FakePty();
    manager = new SessionManager({
      dataDir: tempDir,
      ptyFactory: () => fakePty,
    });
    server = new IpcServer({ manager, socketPath });
    await server.start();

    client = new DeepLatchClient(socketPath);
    await client.connect();
  });

  afterEach(async () => {
    client.disconnect();
    await server.stop();
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("keeps a daemon subscription active until the last local listener unsubscribes", async () => {
    await client.startSession({ id: "shared-subscribe", command: "echo hi" });

    const firstListenerEvents: string[] = [];
    const secondListenerEvents: string[] = [];

    const unsubscribeFirst = await client.subscribe("shared-subscribe", (event) => {
      firstListenerEvents.push(event.data);
    });
    const unsubscribeSecond = await client.subscribe("shared-subscribe", (event) => {
      secondListenerEvents.push(event.data);
    });

    unsubscribeFirst();
    fakePty.emitData("still-streaming\n");

    await waitFor(() => secondListenerEvents.includes("still-streaming"), 1_000);
    expect(firstListenerEvents).not.toContain("still-streaming");

    unsubscribeSecond();
    fakePty.emitData("after-all-unsubscribed\n");

    await sleep(50);
    expect(secondListenerEvents).not.toContain("after-all-unsubscribed");
  });
});

async function waitFor(check: () => boolean, timeoutMs: number): Promise<void> {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    if (check()) {
      return;
    }

    await sleep(10);
  }

  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
