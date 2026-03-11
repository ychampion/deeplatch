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

  it("lists start_session chain fields through the websocket tool catalog", async () => {
    messages = [];

    socket.send(
      JSON.stringify({
        type: "deeplatch.tools.list",
      }),
    );

    const listed = await waitForMessage((message) => message.type === "deeplatch.tools.list.result");
    const tools = Array.isArray(listed.tools) ? listed.tools : [];
    const startTool = tools.find(
      (tool): tool is JsonObject => typeof tool === "object" && tool !== null && (tool as { name?: unknown }).name === "start_session",
    );
    const startSchema = startTool?.inputSchema as JsonObject | undefined;
    const chainSchema = startSchema?.properties && typeof startSchema.properties === "object"
      ? ((startSchema.properties as JsonObject).chain as JsonObject | undefined)
      : undefined;
    const onSuccessSchema = chainSchema?.properties && typeof chainSchema.properties === "object"
      ? ((chainSchema.properties as JsonObject).onSuccess as JsonObject | undefined)
      : undefined;
    const onSuccessProperties = onSuccessSchema?.properties && typeof onSuccessSchema.properties === "object"
      ? (onSuccessSchema.properties as JsonObject)
      : undefined;

    expect(onSuccessProperties?.correlationId).toMatchObject({ type: "string" });
    expect(onSuccessProperties?.stallThresholdMs).toMatchObject({ type: "number" });
    expect(onSuccessProperties?.contract).toMatchObject({
      type: "object",
      properties: {
        exit_code: { type: "number" },
        file_exists: { type: "array", items: { type: "string" } },
        pattern_matched: { type: "string" },
        http_healthy: { type: "string" },
        command: { type: "string" },
      },
    });
    expect(startSchema?.properties && typeof startSchema.properties === "object"
      ? (startSchema.properties as JsonObject).chain_on_success_command
      : undefined).toMatchObject({ type: "string" });
    expect(startSchema?.properties && typeof startSchema.properties === "object"
      ? (startSchema.properties as JsonObject).chain_on_success_id
      : undefined).toMatchObject({ type: "string" });
    expect(startSchema?.properties && typeof startSchema.properties === "object"
      ? (startSchema.properties as JsonObject).chain_on_success_correlation_id
      : undefined).toMatchObject({ type: "string" });
    expect(startSchema?.properties && typeof startSchema.properties === "object"
      ? (startSchema.properties as JsonObject).chain_on_success_contract
      : undefined).toMatchObject({
      type: "object",
      properties: {
        exit_code: { type: "number" },
        file_exists: { type: "array", items: { type: "string" } },
        pattern_matched: { type: "string" },
        http_healthy: { type: "string" },
        command: { type: "string" },
      },
    });
    expect(startSchema?.properties && typeof startSchema.properties === "object"
      ? (startSchema.properties as JsonObject).chain_on_success_stall_threshold_ms
      : undefined).toMatchObject({ type: "number" });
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
