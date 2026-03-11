import { createServer, type IncomingMessage } from "node:http";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { DeepLatchClient } from "../api/client.js";
import { logger } from "../shared/logger.js";
import { DeepLatchMcpServer } from "./server.js";
import { resolveWebSocketConfig } from "./websocket-config.js";

const HEARTBEAT_INTERVAL_MS = 20_000;
const MAX_OUTBOUND_EVENTS_PER_CLIENT = 1_000;

type ProtocolMode = "unknown" | "jsonrpc" | "websocket_mode";

interface JsonRpcRequest {
  id?: number | string;
  method?: string;
  params?: {
    name?: string;
    args?: unknown;
  };
}

interface WebSocketModeRequest {
  type?: string;
  model?: string;
  previous_response_id?: string | null;
  response?: {
    model?: string;
    previous_response_id?: string | null;
  };
  deeplatch_tool?: {
    name?: string;
    args?: unknown;
  };
  name?: string; // compatibility
  args?: unknown; // compatibility
  input?: unknown;
}

interface ClientState {
  alive: boolean;
  protocolMode: ProtocolMode;
  inFlight: boolean;
  outboundEvents: number;
  droppedEvents: number;
  warned: boolean;
  closed: boolean;
  responseCounter: number;
  lastResponseId?: string;
  runtime: DeepLatchMcpServer;
}

function createResponseId(state: ClientState): string {
  state.responseCounter += 1;
  return `dlr_${Date.now()}_${state.responseCounter}`;
}

function extractToolSpecFromInput(input: unknown): { name?: string; args?: unknown } | undefined {
  if (!Array.isArray(input)) {
    return undefined;
  }

  for (const item of input) {
    if (typeof item !== "object" || item === null) {
      continue;
    }

    const record = item as Record<string, unknown>;
    if (record.type !== "deeplatch.tool_call") {
      continue;
    }

    return {
      name: typeof record.name === "string" ? record.name : undefined,
      args: record.args,
    };
  }

  return undefined;
}

function sendPayload(socket: WebSocket, payload: unknown): void {
  if (socket.readyState !== socket.OPEN) {
    return;
  }

  socket.send(JSON.stringify(payload));
}

function sendJsonRpcResult(socket: WebSocket, id: number | string | null, result: unknown): void {
  sendPayload(socket, {
    jsonrpc: "2.0",
    id,
    result,
  });
}

function sendJsonRpcError(
  socket: WebSocket,
  id: number | string | null,
  code: number,
  message: string,
  data?: Record<string, unknown>,
): void {
  sendPayload(socket, {
    jsonrpc: "2.0",
    id,
    error: {
      code,
      message,
      data,
    },
  });
}

function sendWsModeError(
  socket: WebSocket,
  code: string,
  message: string,
  param?: string,
  status = 400,
): void {
  sendPayload(socket, {
    type: "error",
    status,
    error: {
      type: "invalid_request_error",
      code,
      message,
      param,
    },
  });
}

async function main(): Promise<void> {
  const config = resolveWebSocketConfig();
  const client = new DeepLatchClient();
  await client.connect();

  const states = new WeakMap<WebSocket, ClientState>();

  const httpServer = createServer((_: IncomingMessage, response) => {
    response.writeHead(404).end();
  });

  const wsServer = new WebSocketServer({
    server: httpServer,
    path: config.path,
  });

  const cleanupSocket = async (socket: WebSocket): Promise<void> => {
    const state = states.get(socket);
    if (!state || state.closed) {
      return;
    }

    state.closed = true;
    await state.runtime.close().catch(() => {
      // Best effort subscription cleanup.
    });
    states.delete(socket);
  };

  const incrementOutboundOrDrop = (socket: WebSocket, payload: unknown): boolean => {
    const state = states.get(socket);
    if (!state || state.closed) {
      return false;
    }

    if (state.outboundEvents >= MAX_OUTBOUND_EVENTS_PER_CLIENT) {
      state.droppedEvents += 1;
      if (!state.warned) {
        state.warned = true;
        logger.warn(
          {
            droppedEvents: state.droppedEvents,
            maxOutboundEventsPerClient: MAX_OUTBOUND_EVENTS_PER_CLIENT,
          },
          "WebSocket MCP outbound event cap reached; dropping further events for this client",
        );
      }
      return false;
    }

    state.outboundEvents += 1;
    sendPayload(socket, payload);
    return true;
  };

  const handleJsonRpcRequest = async (socket: WebSocket, request: JsonRpcRequest): Promise<void> => {
    const state = states.get(socket);
    if (!state) {
      return;
    }

    if (!request.method) {
      sendJsonRpcError(socket, request.id ?? null, -32600, "Invalid request");
      return;
    }

    if (request.method === "tools/list") {
      sendJsonRpcResult(socket, request.id ?? null, { tools: state.runtime.listTools() });
      return;
    }

    if (request.method !== "tools/call") {
      sendJsonRpcError(socket, request.id ?? null, -32601, `Unknown method: ${request.method}`);
      return;
    }

    if (state.inFlight) {
      sendJsonRpcError(socket, request.id ?? null, -32002, "response_in_progress");
      return;
    }

    const toolName = request.params?.name;
    if (!toolName) {
      sendJsonRpcError(socket, request.id ?? null, -32602, "Missing tool name");
      return;
    }

    state.inFlight = true;
    try {
      const result = await state.runtime.callTool(toolName, request.params?.args ?? {});
      sendJsonRpcResult(socket, request.id ?? null, result);
    } catch (error) {
      sendJsonRpcError(socket, request.id ?? null, -32000, error instanceof Error ? error.message : "Unknown error");
    } finally {
      state.inFlight = false;
    }
  };

  const handleWebSocketModeRequest = async (socket: WebSocket, request: WebSocketModeRequest): Promise<void> => {
    const state = states.get(socket);
    if (!state) {
      return;
    }

    if (!request.type) {
      sendWsModeError(socket, "invalid_request_error", "Missing event type", "type");
      return;
    }

    if (request.type === "ping") {
      sendPayload(socket, { type: "pong" });
      return;
    }

    if (request.type === "deeplatch.tools.list") {
      sendPayload(socket, {
        type: "deeplatch.tools.list.result",
        tools: state.runtime.listTools(),
      });
      return;
    }

    if (request.type === "response.create") {
      const responseBody = request.response ?? {};
      const previousResponseId = request.previous_response_id ?? responseBody.previous_response_id;
      if (previousResponseId && previousResponseId !== state.lastResponseId) {
        sendWsModeError(
          socket,
          "previous_response_not_found",
          `Previous response with id '${previousResponseId}' not found.`,
          "previous_response_id",
        );
        return;
      }

      if (state.inFlight) {
        sendWsModeError(socket, "response_in_progress", "Only one in-flight response is allowed at a time.");
        return;
      }

      const toolSpec = request.deeplatch_tool ?? extractToolSpecFromInput(request.input);
      const toolName = toolSpec?.name;
      if (!toolName) {
        sendWsModeError(
          socket,
          "invalid_request_error",
          "Missing deeplatch_tool.name (or input deeplatch.tool_call item).",
          "deeplatch_tool.name",
        );
        return;
      }

      const responseId = createResponseId(state);
      state.inFlight = true;

      sendPayload(socket, {
        type: "response.created",
        response: {
          id: responseId,
          status: "in_progress",
        },
      });

      try {
        const result = await state.runtime.callTool(toolName, toolSpec.args ?? {});
        state.lastResponseId = responseId;
        sendPayload(socket, {
          type: "response.completed",
          response: {
            id: responseId,
            status: "completed",
            output: [
              {
                type: "deeplatch.tool_result",
                name: toolName,
                result,
              },
            ],
          },
        });
      } catch (error) {
        sendWsModeError(socket, "server_error", error instanceof Error ? error.message : "Unknown server error", undefined, 500);
      } finally {
        state.inFlight = false;
      }
      return;
    }

    if (request.type !== "deeplatch.tool.call") {
      sendWsModeError(socket, "invalid_request_error", `Unknown event type: ${request.type}`, "type");
      return;
    }

    if (state.inFlight) {
      sendWsModeError(socket, "response_in_progress", "Only one in-flight tool call is allowed at a time.");
      return;
    }

    if (!request.name) {
      sendWsModeError(socket, "invalid_request_error", "Missing tool name", "name");
      return;
    }

    state.inFlight = true;
    try {
      const result = await state.runtime.callTool(request.name, request.args ?? {});
      sendPayload(socket, {
        type: "deeplatch.tool.result",
        name: request.name,
        result,
      });
    } catch (error) {
      sendWsModeError(socket, "server_error", error instanceof Error ? error.message : "Unknown server error", undefined, 500);
    } finally {
      state.inFlight = false;
    }
  };

  const handleMessage = async (socket: WebSocket, raw: RawData): Promise<void> => {
    const state = states.get(socket);
    if (!state) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString());
    } catch {
      if (state.protocolMode === "jsonrpc") {
        sendJsonRpcError(socket, null, -32700, "Invalid JSON");
        return;
      }

      sendWsModeError(socket, "invalid_json", "Invalid JSON payload");
      return;
    }

    if (typeof parsed !== "object" || parsed === null) {
      if (state.protocolMode === "jsonrpc") {
        sendJsonRpcError(socket, null, -32600, "Invalid request");
        return;
      }

      sendWsModeError(socket, "invalid_request_error", "Request payload must be an object");
      return;
    }

    const asRecord = parsed as Record<string, unknown>;
    if (typeof asRecord.method === "string") {
      state.protocolMode = "jsonrpc";
      await handleJsonRpcRequest(socket, asRecord as JsonRpcRequest);
      return;
    }

    if (typeof asRecord.type === "string") {
      state.protocolMode = "websocket_mode";
      await handleWebSocketModeRequest(socket, asRecord as WebSocketModeRequest);
      return;
    }

    sendWsModeError(socket, "invalid_request_error", "Request must include either 'method' or 'type'");
  };

  wsServer.on("connection", (socket: WebSocket) => {
    const runtime = new DeepLatchMcpServer(client, async (method, params) => {
      const state = states.get(socket);
      if (!state || state.closed) {
        return;
      }

      if (state.protocolMode === "jsonrpc") {
        incrementOutboundOrDrop(socket, {
          jsonrpc: "2.0",
          method,
          params,
        });
        return;
      }

      incrementOutboundOrDrop(socket, {
        type: "deeplatch.session.event",
        method,
        event: params,
      });
    });

    states.set(socket, {
      alive: true,
      protocolMode: "unknown",
      inFlight: false,
      outboundEvents: 0,
      droppedEvents: 0,
      warned: false,
      closed: false,
      responseCounter: 0,
      runtime,
    });

    socket.on("pong", () => {
      const state = states.get(socket);
      if (state) {
        state.alive = true;
      }
    });

    socket.on("message", (message: RawData) => {
      void handleMessage(socket, message);
    });

    socket.on("close", () => {
      void cleanupSocket(socket);
    });

    socket.on("error", () => {
      void cleanupSocket(socket);
    });
  });

  const heartbeat = setInterval(() => {
    for (const socket of wsServer.clients) {
      const state = states.get(socket);
      if (!state) {
        continue;
      }

      if (!state.alive) {
        socket.terminate();
        void cleanupSocket(socket);
        continue;
      }

      state.alive = false;
      socket.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);

  await new Promise<void>((resolve) => {
    httpServer.listen(config.port, config.host, () => {
      logger.info({ url: `ws://${config.host}:${config.port}${config.path}` }, "DeepLatch WebSocket MCP adapter listening");
      resolve();
    });
  });

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    logger.info({ signal }, "Shutting down WebSocket MCP adapter");
    clearInterval(heartbeat);

    for (const socket of wsServer.clients) {
      socket.close();
      void cleanupSocket(socket);
    }

    await new Promise<void>((resolve) => {
      wsServer.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });

    client.disconnect();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });

  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

void main().catch((error) => {
  process.stderr.write(`mcp websocket start failed: ${error instanceof Error ? error.message : "unknown"}\n`);
  process.exit(1);
});
