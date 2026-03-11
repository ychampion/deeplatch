import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod/v4";
import type { DeepLatchClient } from "../api/client.js";
import { DeepLatchError } from "../shared/errors.js";
import type { ChainedSessionSpec, SessionEvent, SessionChainState } from "../shared/types.js";
import { DEEPLATCH_VERSION } from "../shared/version.js";

const MCP_SERVER_NAME = "deeplatch";
const MCP_SERVER_VERSION = DEEPLATCH_VERSION;
const SESSION_EVENT_NOTIFICATION_METHOD = "notifications/deeplatch/session_event";

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

type NotificationEmitter = (method: string, params: unknown) => void | Promise<void>;

function emitServerNotification(server: McpServer, method: string, params: unknown): Promise<void> {
  return server.server.notification({ method, params } as Parameters<McpServer["server"]["notification"]>[0]);
}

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

function requiredNumber(args: Record<string, unknown>, key: string): number {
  const value = args[key];
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new DeepLatchError("ERR_INVALID_PARAMS", `missing required number: ${key}`);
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

function optionalStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined) {
    return undefined;
  }

  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new DeepLatchError("ERR_INVALID_PARAMS", `invalid string array: ${key}`);
  }

  return value as string[];
}

function optionalContract(args: Record<string, unknown>, key: string) {
  const value = optionalRecord(args, key);
  if (!value) {
    return undefined;
  }

  return {
    exit_code: optionalNumber(value, "exit_code"),
    file_exists: optionalStringArray(value, "file_exists"),
    pattern_matched: optionalString(value, "pattern_matched"),
    http_healthy: optionalString(value, "http_healthy"),
    command: optionalString(value, "command"),
  };
}

function optionalChain(args: Record<string, unknown>, key: string): SessionChainState | undefined {
  const value = args[key];
  if (value === undefined) {
    return undefined;
  }

  const chain = asRecord(value);
  const onSuccessRaw = chain.onSuccess;
  if (onSuccessRaw === undefined) {
    throw new DeepLatchError("ERR_INVALID_PARAMS", `${key}.onSuccess is required`);
  }

  const onSuccess = asRecord(onSuccessRaw);
  const command = onSuccess.command;
  if (typeof command !== "string" || command.length === 0) {
    throw new DeepLatchError("ERR_INVALID_PARAMS", `${key}.onSuccess.command is required`);
  }

  const next: ChainedSessionSpec = {
    command,
    id: optionalString(onSuccess, "id"),
    cwd: optionalString(onSuccess, "cwd"),
    shell: optionalString(onSuccess, "shell"),
    env: optionalStringRecord(onSuccess, "env"),
    tags: optionalStringRecord(onSuccess, "tags"),
    metadata: optionalRecord(onSuccess, "metadata"),
    noOutputTimeoutMs: optionalNumber(onSuccess, "noOutputTimeoutMs"),
    correlationId: optionalString(onSuccess, "correlationId"),
    contract: optionalContract(onSuccess, "contract"),
    stallThresholdMs: optionalNumber(onSuccess, "stallThresholdMs"),
  };

  return {
    onSuccess: next,
  };
}

function optionalChainFromFlatArgs(args: Record<string, unknown>): SessionChainState | undefined {
  const command = optionalString(args, "chain_on_success_command");
  if (!command) {
    return undefined;
  }

  return {
    onSuccess: {
      command,
      id: optionalString(args, "chain_on_success_id"),
      correlationId: optionalString(args, "chain_on_success_correlation_id"),
      contract: optionalContract(args, "chain_on_success_contract"),
      stallThresholdMs: optionalNumber(args, "chain_on_success_stall_threshold_ms"),
    },
  };
}

function toTextResult(data: unknown): CallToolResult {
  const text =
    typeof data === "string"
      ? data
      : (() => {
          try {
            const serialized = JSON.stringify(data, null, 2);
            return serialized ?? String(data);
          } catch {
            return String(data);
          }
        })();

  return {
    content: [
      {
        type: "text",
        text,
      },
    ],
    ...(data && typeof data === "object" && !Array.isArray(data)
      ? { structuredContent: data as Record<string, unknown> }
      : {}),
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
        conventions: { type: "string" },
        no_output_timeout_ms: { type: "number" },
        stall_threshold_ms: { type: "number" },
        tags: { type: "object" },
        metadata: { type: "object" },
        cwd: { type: "string" },
        shell: { type: "string" },
        correlation_id: { type: "string" },
        contract: {
          type: "object",
          properties: {
            exit_code: { type: "number" },
            file_exists: { type: "array", items: { type: "string" } },
            pattern_matched: { type: "string" },
            http_healthy: { type: "string" },
            command: { type: "string" },
          },
        },
        chain: {
          type: "object",
          properties: {
            onSuccess: {
              type: "object",
              properties: {
                id: { type: "string" },
                command: { type: "string" },
                cwd: { type: "string" },
                shell: { type: "string" },
                env: { type: "object" },
                tags: { type: "object" },
                metadata: { type: "object" },
                noOutputTimeoutMs: { type: "number" },
                correlationId: { type: "string" },
                contract: {
                  type: "object",
                  properties: {
                    exit_code: { type: "number" },
                    file_exists: { type: "array", items: { type: "string" } },
                    pattern_matched: { type: "string" },
                    http_healthy: { type: "string" },
                    command: { type: "string" },
                  },
                },
                stallThresholdMs: { type: "number" },
              },
              required: ["command"],
            },
          },
          required: ["onSuccess"],
        },
        chain_on_success_command: { type: "string" },
        chain_on_success_id: { type: "string" },
        chain_on_success_correlation_id: { type: "string" },
        chain_on_success_contract: {
          type: "object",
          properties: {
            exit_code: { type: "number" },
            file_exists: { type: "array", items: { type: "string" } },
            pattern_matched: { type: "string" },
            http_healthy: { type: "string" },
            command: { type: "string" },
          },
        },
        chain_on_success_stall_threshold_ms: { type: "number" },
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
    name: "get_context",
    description: "Return compact, process-aware context for a session.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        since_sequence: { type: "number" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "get_conventions",
    description: "Return merged conventions discovered for a session and acknowledge any pending convention update blocker.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "get_memory_proposals",
    description: "Return memory proposals learned from a completed session.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "get_session_summary",
    description: "Summarize a session into compact debugging context.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        tail_lines: { type: "number" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "summarize_session",
    description: "Alias for get_session_summary.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        tail_lines: { type: "number" },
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
    name: "acquire_session",
    description: "Acquire a driver lease for a session.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        ttl_ms: { type: "number" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "observe_session",
    description: "Acquire an observer lease for a session.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        ttl_ms: { type: "number" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "release_session",
    description: "Release a session lease held by this MCP client.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "get_resources",
    description: "List tracked open and closed resources owned by sessions.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "find_resource",
    description: "Find the tracked session that owns a port.",
    inputSchema: {
      type: "object",
      properties: {
        port: { type: "number" },
      },
      required: ["port"],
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
      case "start_session": {
        const session = await this.client.startSession({
          id: requiredString(args, "id"),
          command: requiredString(args, "command"),
          env: optionalStringRecord(args, "env"),
          conventions: optionalString(args, "conventions"),
          noOutputTimeoutMs: optionalNumber(args, "no_output_timeout_ms"),
          stallThresholdMs: optionalNumber(args, "stall_threshold_ms"),
          tags: optionalStringRecord(args, "tags"),
          metadata: optionalRecord(args, "metadata"),
          cwd: optionalString(args, "cwd"),
          shell: optionalString(args, "shell"),
          correlationId: optionalString(args, "correlation_id"),
          contract: optionalContract(args, "contract"),
          chain: optionalChain(args, "chain") ?? optionalChainFromFlatArgs(args),
        });
        const conventions = await this.client.getConventions(session.id);
        return {
          session,
          conventions: conventions.conventions,
          conventionSources: conventions.sources,
        };
      }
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
      case "get_context":
        return await this.client.getSessionContext(
          requiredString(args, "session_id"),
          optionalNumber(args, "since_sequence"),
        );
      case "get_conventions":
        return await this.client.getConventions(requiredString(args, "session_id"));
      case "get_memory_proposals":
        return await this.client.getMemoryProposals(requiredString(args, "session_id"));
      case "get_session_summary":
      case "summarize_session":
        return await this.client.getSessionSummary(requiredString(args, "session_id"), optionalNumber(args, "tail_lines"));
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
      case "acquire_session":
        return await this.client.acquireSession(requiredString(args, "session_id"), "driver", optionalNumber(args, "ttl_ms"));
      case "observe_session":
        return await this.client.observeSession(requiredString(args, "session_id"), optionalNumber(args, "ttl_ms"));
      case "release_session":
        return await this.client.releaseSession(requiredString(args, "session_id"));
      case "get_resources":
        return await this.client.getResources();
      case "find_resource":
        return await this.client.findResource(requiredNumber(args, "port"));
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
    await emitServerNotification(server, method, params);
  });

  server.registerTool(
    "start_session",
    {
      description: "Start a new process session.",
      inputSchema: {
        id: z.string().min(1),
        command: z.string().min(1),
        env: z.record(z.string(), z.string()).optional(),
        conventions: z.string().optional(),
        no_output_timeout_ms: z.number().int().nonnegative().optional(),
        stall_threshold_ms: z.number().int().nonnegative().optional(),
        tags: z.record(z.string(), z.string()).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        cwd: z.string().optional(),
        shell: z.string().optional(),
        correlation_id: z.string().optional(),
        contract: z.object({
          exit_code: z.number().int().optional(),
          file_exists: z.array(z.string()).optional(),
          pattern_matched: z.string().optional(),
          http_healthy: z.string().optional(),
          command: z.string().optional(),
        }).optional(),
        chain: z.object({
          onSuccess: z.object({
            id: z.string().min(1).optional(),
            command: z.string().min(1),
            cwd: z.string().optional(),
            shell: z.string().optional(),
            env: z.record(z.string(), z.string()).optional(),
            tags: z.record(z.string(), z.string()).optional(),
            metadata: z.record(z.string(), z.unknown()).optional(),
            noOutputTimeoutMs: z.number().int().nonnegative().optional(),
            correlationId: z.string().optional(),
            contract: z.object({
              exit_code: z.number().int().optional(),
              file_exists: z.array(z.string()).optional(),
              pattern_matched: z.string().optional(),
              http_healthy: z.string().optional(),
              command: z.string().optional(),
            }).optional(),
            stallThresholdMs: z.number().int().nonnegative().optional(),
          }),
        }).optional(),
        chain_on_success_command: z.string().min(1).optional(),
        chain_on_success_id: z.string().min(1).optional(),
        chain_on_success_correlation_id: z.string().optional(),
        chain_on_success_contract: z.object({
          exit_code: z.number().int().optional(),
          file_exists: z.array(z.string()).optional(),
          pattern_matched: z.string().optional(),
          http_healthy: z.string().optional(),
          command: z.string().optional(),
        }).optional(),
        chain_on_success_stall_threshold_ms: z.number().int().nonnegative().optional(),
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
    "get_context",
    {
      description: "Return compact, process-aware context for a session.",
      inputSchema: {
        session_id: z.string().min(1),
        since_sequence: z.number().int().nonnegative().optional(),
      },
    },
    toolHandler(runtime, "get_context"),
  );

  server.registerTool(
    "get_conventions",
    {
      description: "Return merged conventions discovered for a session and acknowledge pending convention updates.",
      inputSchema: {
        session_id: z.string().min(1),
      },
    },
    toolHandler(runtime, "get_conventions"),
  );

  server.registerTool(
    "get_memory_proposals",
    {
      description: "Return memory proposals learned from a completed session.",
      inputSchema: {
        session_id: z.string().min(1),
      },
    },
    toolHandler(runtime, "get_memory_proposals"),
  );

  server.registerTool(
    "get_session_summary",
    {
      description: "Summarize a session into compact debugging context.",
      inputSchema: {
        session_id: z.string().min(1),
        tail_lines: z.number().int().positive().optional(),
      },
    },
    toolHandler(runtime, "get_session_summary"),
  );

  server.registerTool(
    "summarize_session",
    {
      description: "Summarize session output into compact debugging context.",
      inputSchema: {
        session_id: z.string().min(1),
        tail_lines: z.number().int().positive().optional(),
      },
    },
    toolHandler(runtime, "summarize_session"),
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
    "acquire_session",
    {
      description: "Acquire a driver lease for a session.",
      inputSchema: {
        session_id: z.string().min(1),
        ttl_ms: z.number().int().positive().optional(),
      },
    },
    toolHandler(runtime, "acquire_session"),
  );

  server.registerTool(
    "observe_session",
    {
      description: "Acquire an observer lease for a session.",
      inputSchema: {
        session_id: z.string().min(1),
        ttl_ms: z.number().int().positive().optional(),
      },
    },
    toolHandler(runtime, "observe_session"),
  );

  server.registerTool(
    "release_session",
    {
      description: "Release a session lease held by this MCP client.",
      inputSchema: {
        session_id: z.string().min(1),
      },
    },
    toolHandler(runtime, "release_session"),
  );

  server.registerTool(
    "get_resources",
    {
      description: "List tracked open and closed resources owned by sessions.",
    },
    toolHandler(runtime, "get_resources"),
  );

  server.registerTool(
    "find_resource",
    {
      description: "Find the tracked session that owns a port.",
      inputSchema: {
        port: z.number().int().positive(),
      },
    },
    toolHandler(runtime, "find_resource"),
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
