import type { DeepLatchClient } from "../api/client.js";

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected an object argument");
  }

  return value as Record<string, unknown>;
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing required string: ${key}`);
  }

  return value;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new Error(`Invalid string: ${key}`);
  }

  return value;
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "number") {
    throw new Error(`Invalid number: ${key}`);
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

export class DeepLatchMcpServer {
  private readonly client: DeepLatchClient;
  private readonly subscriptions = new Map<string, () => void>();

  public constructor(client: DeepLatchClient) {
    this.client = client;
  }

  public listTools(): McpTool[] {
    return [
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
      {
        name: "get_session",
        description: "Get details for a session",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
      {
        name: "list_sessions",
        description: "List sessions",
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
        description: "Update session tags/metadata",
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
        description: "Delete a session",
        inputSchema: {
          type: "object",
          properties: {
            id: { type: "string" },
          },
          required: ["id"],
        },
      },
      {
        name: "send_input",
        description: "Send stdin to a session. Enforced: 64KB per call, 100 calls/s.",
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
        name: "wait_for",
        description: "Wait for a regex pattern in session output",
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
        name: "get_output",
        description: "Get buffered output for a session",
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
        name: "subscribe",
        description: "Subscribe to session event stream",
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
        description: "Unsubscribe from a session event stream",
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
        description: "Stop/kill a session",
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
        name: "get_snapshot",
        description: "Get all sessions + host state",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "list_capabilities",
        description: "Get daemon capability and policy limits",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
    ];
  }

  public async callTool(name: string, rawArgs: unknown): Promise<unknown> {
    const args = asRecord(rawArgs ?? {});

    switch (name) {
      case "start_session": {
        const id = requiredString(args, "id");
        const command = requiredString(args, "command");
        const cwd = optionalString(args, "cwd");
        const env = optionalRecord(args, "env") as Record<string, string> | undefined;
        const shell = optionalString(args, "shell");
        const noOutputTimeoutMs = optionalNumber(args, "no_output_timeout_ms");
        const tags = optionalRecord(args, "tags") as Record<string, string> | undefined;
        const metadata = optionalRecord(args, "metadata");
        const correlationId = optionalString(args, "correlation_id");
        return await this.client.startSession({ id, command, cwd, env, shell, noOutputTimeoutMs, tags, metadata, correlationId });
      }
      case "get_session":
        return await this.client.getSession(requiredString(args, "id"));
      case "list_sessions":
        return await this.client.listSessions({
          status: optionalString(args, "status") as "running" | "exited" | "lost" | undefined,
          tag: optionalString(args, "tag"),
        });
      case "update_session": {
        const id = requiredString(args, "id");
        const tags = optionalRecord(args, "tags") as Record<string, string> | undefined;
        const metadata = optionalRecord(args, "metadata");
        return await this.client.updateSession(id, {
          tags,
          metadata,
        });
      }
      case "delete_session":
        return await this.client.deleteSession(requiredString(args, "id"));
      case "send_input": {
        const sessionId = requiredString(args, "session_id");
        const input = requiredString(args, "input");
        return await this.client.sendInput(sessionId, input);
      }
      case "wait_for": {
        const sessionId = requiredString(args, "session_id");
        const pattern = requiredString(args, "pattern");
        const timeoutMs = optionalNumber(args, "timeout_ms");
        const flags = optionalString(args, "flags");
        return await this.client.waitForSession(sessionId, pattern, timeoutMs, flags);
      }
      case "get_output": {
        const sessionId = requiredString(args, "session_id");
        const sinceSequence = optionalNumber(args, "since_sequence");
        const count = optionalNumber(args, "count");
        return await this.client.getOutput(sessionId, sinceSequence, count);
      }
      case "subscribe": {
        const sessionId = requiredString(args, "session_id");
        if (this.subscriptions.has(sessionId)) {
          return { subscribed: true, sessionId, alreadySubscribed: true };
        }

        const unsubscribe = await this.client.subscribe(sessionId, () => {
          // Streaming callbacks are maintained on this MCP process.
        });
        this.subscriptions.set(sessionId, unsubscribe);
        return {
          subscribed: true,
          sessionId,
          alreadySubscribed: false,
        };
      }
      case "unsubscribe": {
        const sessionId = requiredString(args, "session_id");
        const unsubscribe = this.subscriptions.get(sessionId);
        if (!unsubscribe) {
          return { unsubscribed: true, sessionId, alreadyUnsubscribed: true };
        }

        unsubscribe();
        this.subscriptions.delete(sessionId);
        return { unsubscribed: true, sessionId, alreadyUnsubscribed: false };
      }
      case "stop_session": {
        const sessionId = requiredString(args, "session_id");
        const signal = optionalString(args, "signal");
        return await this.client.stopSession(sessionId, signal);
      }
      case "get_snapshot":
        return await this.client.getSnapshot();
      case "list_capabilities":
        return await this.client.getCapabilities();
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }
}
