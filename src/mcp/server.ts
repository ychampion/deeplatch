import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod/v4";
import type { DeepLatchClient } from "../api/client.js";
import { DeepLatchError } from "../shared/errors.js";
import type { SessionEvent } from "../shared/types.js";

const MCP_SERVER_NAME = "deeplatch";
const MCP_SERVER_VERSION = "1.0.0";
const SESSION_EVENT_NOTIFICATION_METHOD = "notifications/deeplatch/session_event";

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

type NotificationEmitter = (method: string, params: unknown) => void | Promise<void>;

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new DeepLatchError("ERR_INVALID_PARAMS", "tool arguments must be an object");
  }

  return value as Record<string, unknown>;
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new DeepLatchError("ERR_INVALID_PARAMS", `missing required string: ${key}`);
  }

  return value;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new DeepLatchError("ERR_INVALID_PARAMS", `invalid string: ${key}`);
  }

  return value;
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "number") {
    throw new DeepLatchError("ERR_INVALID_PARAMS", `invalid number: ${key}`);
  }

  return value;
}

function optionalRecord(args: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = args[key];
  if (value === undefined) {
    return undefined;
  }

  return asRecord(value);
}

function optionalStringRecord(args: Record<string, unknown>, key: string): Record<string, string> | undefined {
  const value = optionalRecord(args, key);
  if (!value) {
    return undefined;
  }

  for (const [entryKey, entryValue] of Object.entries(value)) {
    if (typeof entryValue !== "string") {
      throw new DeepLatchError("ERR_INVALID_PARAMS", `invalid string value for ${key}.${entryKey}`);
    }
  }

  return value as Record<string, string>;
}

function toTextResult(data: unknown): CallToolResult {
  return {
    content: [
      {
        name: "start_session",
        description: "Start a new process session",
        inputSchema: {
          type: "object",
          properties: {
            id: { type: "string" },
            command: { type: "string" },
            cwd: { type: "string" },
            env: { type: "object" },
            shell: { type: "string" },
            no_output_timeout_ms: { type: "number" },
            tags: { type: "object" },
            metadata: { type: "object" },
            correlation_id: { type: "string" },
          },
          required: ["id", "command"],
        },
      },
    ],
    structuredContent: data as Record<string, unknown>,
  };
}

function toErrorResult(error: unknown): CallToolResult {
  if (error instanceof DeepLatchError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `${error.code}: ${error.message}`,
        },
      ],
      structuredContent: {
        error: {
          code: error.code,
          message: error.message,
          details: error.details ?? {},
        },
      },
    };
  }

  const message = error instanceof Error ? error.message : "Unknown error";
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: `ERR_INTERNAL: ${message}`,
      },
    ],
    structuredContent: {
      error: {
        code: "ERR_INTERNAL",
        message,
      },
    },
  };
}

const TOOL_CATALOG: McpToolDescriptor[] = [
  {
    name: "start_session",
    description: "Start a new process session.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        command: { type: "string" },
        env: { type: "object" },
        no_output_timeout_ms: { type: "number" },
        tags: { type: "object" },
        metadata: { type: "object" },
        cwd: { type: "string" },
        shell: { type: "string" },
        correlation_id: { type: "string" },
      },
      required: ["id", "command"],
    },
  },
  {
    name: "get_session",
    description: "Get details for a session.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "list_sessions",
    description: "List sessions with optional status/tag filters.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string" },
        tag: { type: "string" },
      },
    },
  },
  {
    name: "update_session",
    description: "Update session tags and metadata.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        tags: { type: "object" },
        metadata: { type: "object" },
      },
      required: ["id"],
    },
  },
  {
    name: "delete_session",
    description: "Delete a session.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "get_output",
    description: "Read buffered output from a session.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        since_sequence: { type: "number" },
        count: { type: "number" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "wait_for",
    description: "Wait until a regex pattern appears in session output or timeout.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        pattern: { type: "string" },
        timeout_ms: { type: "number" },
        flags: { type: "string" },
      },
      required: ["session_id", "pattern"],
    },
  },
  {
    name: "subscribe",
    description: "Subscribe to live session events.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "unsubscribe",
    description: "Unsubscribe from live session events.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "stop_session",
    description: "Stop or kill a running session.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        signal: { type: "string" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "send_input",
    description: "Send stdin input to a running session.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        input: { type: "string" },
      },
      required: ["session_id", "input"],
    },
  },
  {
    name: "get_snapshot",
    description: "Get all sessions and host runtime state.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "list_capabilities",
    description: "List daemon capabilities, limits, and timeout defaults.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

export class DeepLatchMcpServer {
  private readonly subscriptions = new Map<string, () => void>();

  public constructor(
    private readonly client: DeepLatchClient,
    private readonly emitNotification?: NotificationEmitter,
  ) {}

  public listTools(): McpToolDescriptor[] {
    return TOOL_CATALOG;
  }

  public async callTool(name: string, rawArgs: unknown): Promise<unknown> {
    const args = asRecord(rawArgs ?? {});

    switch (name) {
      case "start_session":
        return await this.client.startSession({
          id: requiredString(args, "id"),
          command: requiredString(args, "command"),
          env: optionalStringRecord(args, "env"),
          noOutputTimeoutMs: optionalNumber(args, "no_output_timeout_ms"),
          tags: optionalStringRecord(args, "tags"),
          metadata: optionalRecord(args, "metadata"),
          cwd: optionalString(args, "cwd"),
          shell: optionalString(args, "shell"),
          correlationId: optionalString(args, "correlation_id"),
        });
      case "get_session":
        return await this.client.getSession(requiredString(args, "id"));
      case "list_sessions":
        return await this.client.listSessions({
          status: optionalString(args, "status") as "running" | "exited" | "lost" | undefined,
          tag: optionalString(args, "tag"),
        });
      case "update_session":
        return await this.client.updateSession(requiredString(args, "id"), {
          tags: optionalStringRecord(args, "tags"),
          metadata: optionalRecord(args, "metadata"),
        });
      case "delete_session":
        return await this.client.deleteSession(requiredString(args, "id"));
      case "get_output":
        return await this.client.getOutput(
          requiredString(args, "session_id"),
          optionalNumber(args, "since_sequence"),
          optionalNumber(args, "count"),
        );
      case "wait_for":
        return await this.client.waitForSession(
          requiredString(args, "session_id"),
          requiredString(args, "pattern"),
          optionalNumber(args, "timeout_ms"),
          optionalString(args, "flags"),
        );
      case "subscribe":
        return await this.subscribe(requiredString(args, "session_id"));
      case "unsubscribe":
        return this.unsubscribe(requiredString(args, "session_id"));
      case "stop_session":
        return await this.client.stopSession(requiredString(args, "session_id"), optionalString(args, "signal"));
      case "send_input":
        return await this.client.sendInput(requiredString(args, "session_id"), requiredString(args, "input"));
      case "get_snapshot":
        return await this.client.getSnapshot();
      case "list_capabilities":
        return await this.client.getCapabilities();
      default:
        throw new DeepLatchError("ERR_INVALID_PARAMS", `unknown tool: ${name}`);
    }
  }

  public async close(): Promise<void> {
    for (const unsubscribe of this.subscriptions.values()) {
      unsubscribe();
    }
    this.subscriptions.clear();
  }

  private async subscribe(sessionId: string): Promise<{ subscribed: boolean; sessionId: string; alreadySubscribed: boolean }> {
    if (this.subscriptions.has(sessionId)) {
      return {
        subscribed: true,
        sessionId,
        alreadySubscribed: true,
      };
    }

    const unsubscribe = await this.client.subscribe(sessionId, (event) => {
      if (!event) {
        return;
      }

      void this.forwardSessionEvent(event as SessionEvent);
    });

    this.subscriptions.set(sessionId, unsubscribe);
    return {
      subscribed: true,
      sessionId,
      alreadySubscribed: false,
    };
  }

  private unsubscribe(sessionId: string): { unsubscribed: boolean; sessionId: string; alreadyUnsubscribed: boolean } {
    const unsubscribe = this.subscriptions.get(sessionId);
    if (!unsubscribe) {
      return {
        unsubscribed: true,
        sessionId,
        alreadyUnsubscribed: true,
      };
    }

    unsubscribe();
    this.subscriptions.delete(sessionId);
    return {
      unsubscribed: true,
      sessionId,
      alreadyUnsubscribed: false,
    };
  }

  private async forwardSessionEvent(event: SessionEvent): Promise<void> {
    if (!this.emitNotification) {
      return;
    }

    await this.emitNotification(SESSION_EVENT_NOTIFICATION_METHOD, event);
  }
}

function toolHandler<Args extends Record<string, unknown>>(
  runtime: DeepLatchMcpServer,
  name: string,
): (args: Args) => Promise<CallToolResult> {
  return async (args: Args): Promise<CallToolResult> => {
    try {
      const result = await runtime.callTool(name, args);
      return toTextResult(result);
    } catch (error) {
      return toErrorResult(error);
    }
  };
}

export interface McpServerBundle {
  server: McpServer;
  runtime: DeepLatchMcpServer;
}

export function createMcpServer(client: DeepLatchClient): McpServerBundle {
  const server = new McpServer({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  });

  const runtime = new DeepLatchMcpServer(client, async (method, params) => {
    await server.server.notification({ method, params } as never);
  });

  server.registerTool(
    "start_session",
    {
      description: "Start a new process session.",
      inputSchema: {
        id: z.string().min(1),
        command: z.string().min(1),
        env: z.record(z.string(), z.string()).optional(),
        no_output_timeout_ms: z.number().int().nonnegative().optional(),
        tags: z.record(z.string(), z.string()).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        cwd: z.string().optional(),
        shell: z.string().optional(),
        correlation_id: z.string().optional(),
      },
    },
    toolHandler(runtime, "start_session"),
  );

  server.registerTool(
    "get_session",
    {
      description: "Get details for a session.",
      inputSchema: {
        id: z.string().min(1),
      },
    },
    toolHandler(runtime, "get_session"),
  );

  server.registerTool(
    "list_sessions",
    {
      description: "List sessions with optional status/tag filters.",
      inputSchema: {
        status: z.enum(["running", "exited", "lost"]).optional(),
        tag: z.string().optional(),
      },
    },
    toolHandler(runtime, "list_sessions"),
  );

  server.registerTool(
    "update_session",
    {
      description: "Update session tags and metadata.",
      inputSchema: {
        id: z.string().min(1),
        tags: z.record(z.string(), z.string()).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      },
    },
    toolHandler(runtime, "update_session"),
  );

  server.registerTool(
    "delete_session",
    {
      description: "Delete a session.",
      inputSchema: {
        id: z.string().min(1),
      },
    },
    toolHandler(runtime, "delete_session"),
  );

  server.registerTool(
    "get_output",
    {
      description: "Read buffered output from a session.",
      inputSchema: {
        session_id: z.string().min(1),
        since_sequence: z.number().int().nonnegative().optional(),
        count: z.number().int().positive().optional(),
      },
    },
    toolHandler(runtime, "get_output"),
  );

  server.registerTool(
    "wait_for",
    {
      description: "Wait until a regex pattern appears in session output or timeout.",
      inputSchema: {
        session_id: z.string().min(1),
        pattern: z.string().min(1),
        timeout_ms: z.number().int().positive().optional(),
        flags: z.string().optional(),
      },
    },
    toolHandler(runtime, "wait_for"),
  );

  server.registerTool(
    "subscribe",
    {
      description: "Subscribe to live session events.",
      inputSchema: {
        session_id: z.string().min(1),
      },
    },
    toolHandler(runtime, "subscribe"),
  );

  server.registerTool(
    "unsubscribe",
    {
      description: "Unsubscribe from live session events.",
      inputSchema: {
        session_id: z.string().min(1),
      },
    },
    toolHandler(runtime, "unsubscribe"),
  );

  server.registerTool(
    "stop_session",
    {
      description: "Stop or kill a running session.",
      inputSchema: {
        session_id: z.string().min(1),
        signal: z.string().optional(),
      },
    },
    toolHandler(runtime, "stop_session"),
  );

  server.registerTool(
    "send_input",
    {
      description: "Send stdin input to a running session.",
      inputSchema: {
        session_id: z.string().min(1),
        input: z.string(),
      },
    },
    toolHandler(runtime, "send_input"),
  );

  server.registerTool(
    "get_snapshot",
    {
      description: "Get all sessions and host runtime state.",
    },
    toolHandler(runtime, "get_snapshot"),
  );

  server.registerTool(
    "list_capabilities",
    {
      description: "List daemon capabilities, limits, and timeout defaults.",
    },
    toolHandler(runtime, "list_capabilities"),
  );

  return { server, runtime };
}
