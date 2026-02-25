import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startDaemon, startMcpWebSocketAdapter, unixOrWindowsCommand, type AdapterHandle, type DaemonHandle } from "./helpers.js";

type JsonObject = Record<string, unknown>;

describe("DeepLatch WebSocket mode adapter", () => {
  let daemon: DaemonHandle;
  let adapter: AdapterHandle;
  let socket: WebSocket;
  let messages: JsonObject[] = [];

  beforeAll(async () => {
    daemon = await startDaemon();
    adapter = await startMcpWebSocketAdapter({
      DEEPLATCH_DATA_DIR: daemon.dataDir,
      DEEPLATCH_SOCKET_PATH: daemon.socketPath,
      DEEPLATCH_LOG_LEVEL: "error",
    });

    socket = await new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket("ws://127.0.0.1:8765/mcp");
      ws.once("open", () => resolve(ws));
      ws.once("error", reject);
    });

    socket.on("message", (raw) => {
      try {
        messages.push(JSON.parse(raw.toString()) as JsonObject);
      } catch {
        // Ignore malformed test payloads.
      }
    });
  }, 30_000);

  afterAll(async () => {
    socket?.close();
    await adapter?.stop();
    await daemon?.stop();
  });

  it("supports response.create flow with response.created/response.completed", async () => {
    messages = [];
    const marker = "WS_MODE_HELLO";
    const sessionId = "ws-mode-session";

    socket.send(
      JSON.stringify({
        type: "response.create",
        deeplatch_tool: {
          name: "start_session",
          args: {
            id: sessionId,
            command: unixOrWindowsCommand(`echo ${marker}`, `Write-Output ${marker}`),
          },
        },
      }),
    );

    const created = await waitForMessage((message) => message.type === "response.created");
    expect(created.response).toBeTypeOf("object");

    const completed = await waitForMessage((message) => message.type === "response.completed");
    const output = (completed.response as { output?: unknown[] }).output ?? [];
    expect(Array.isArray(output)).toBe(true);
    expect(JSON.stringify(output)).toContain(sessionId);
  });

  it("enforces previous_response_id and in-flight guard", async () => {
    messages = [];
    const sessionId = "ws-mode-guard";

    socket.send(
      JSON.stringify({
        type: "response.create",
        deeplatch_tool: {
          name: "start_session",
          args: {
            id: sessionId,
            command: unixOrWindowsCommand("sleep 2", "Start-Sleep -Seconds 2"),
          },
        },
      }),
    );
    await waitForMessage((message) => message.type === "response.completed");

    socket.send(
      JSON.stringify({
        type: "response.create",
        previous_response_id: "does-not-exist",
        deeplatch_tool: {
          name: "list_capabilities",
          args: {},
        },
      }),
    );

    const previousNotFound = await waitForMessage(
      (message) => message.type === "error" && (message.error as { code?: string })?.code === "previous_response_not_found",
    );
    expect((previousNotFound.error as { code?: string }).code).toBe("previous_response_not_found");

    socket.send(
      JSON.stringify({
        type: "response.create",
        deeplatch_tool: {
          name: "wait_for",
          args: {
            session_id: sessionId,
            pattern: "never-happens",
            timeout_ms: 1200,
          },
        },
      }),
    );

    socket.send(
      JSON.stringify({
        type: "response.create",
        deeplatch_tool: {
          name: "list_capabilities",
          args: {},
        },
      }),
    );

    const inProgress = await waitForMessage(
      (message) => message.type === "error" && (message.error as { code?: string })?.code === "response_in_progress",
    );
    expect((inProgress.error as { code?: string }).code).toBe("response_in_progress");
  });

  async function waitForMessage(
    predicate: (message: JsonObject) => boolean,
    timeoutMs = 10_000,
  ): Promise<JsonObject> {
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
      const index = messages.findIndex(predicate);
      if (index !== -1) {
        const [message] = messages.splice(index, 1);
        return message as JsonObject;
      }

      await sleep(25);
    }

    throw new Error(`Timed out waiting for WebSocket message. Seen: ${JSON.stringify(messages, null, 2)}`);
  }
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
