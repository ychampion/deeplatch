import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod/v4";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startDaemon, unixOrWindowsCommand, waitForCondition, type DaemonHandle } from "./helpers.js";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function asStructured<T>(result: unknown): T {
  if (typeof result !== "object" || result === null) {
    return {} as T;
  }

  const topLevel = result as Record<string, unknown>;
  if ("structuredContent" in topLevel) {
    return (topLevel.structuredContent ?? {}) as T;
  }

  const nested = topLevel.toolResult;
  if (typeof nested === "object" && nested !== null && "structuredContent" in nested) {
    return ((nested as { structuredContent?: unknown }).structuredContent ?? {}) as T;
  }

  return {} as T;
}

function isToolError(result: unknown): boolean {
  if (typeof result !== "object" || result === null) {
    return true;
  }

  const topLevel = result as Record<string, unknown>;
  if (typeof topLevel.isError === "boolean") {
    return topLevel.isError;
  }

  const nested = topLevel.toolResult;
  if (typeof nested === "object" && nested !== null && typeof (nested as Record<string, unknown>).isError === "boolean") {
    return Boolean((nested as Record<string, unknown>).isError);
  }

  return false;
}

function toolText(result: unknown): string {
  if (typeof result !== "object" || result === null) {
    return "";
  }

  const topLevel = result as Record<string, unknown>;
  const content = Array.isArray(topLevel.content) ? topLevel.content : [];
  const firstText = content.find((entry) => typeof entry === "object" && entry !== null && (entry as { type?: string }).type === "text") as
    | { text?: string }
    | undefined;

  if (typeof firstText?.text === "string") {
    return firstText.text;
  }

  const nested = topLevel.toolResult;
  if (typeof nested === "object" && nested !== null) {
    return toolText(nested);
  }

  return "";
}

function inheritedEnvironment(): Record<string, string> {
  const entries = Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return Object.fromEntries(entries);
}

describe("MCP v1.0 compliance", () => {
  let daemon: DaemonHandle;
  let transport: StdioClientTransport;
  let client: Client;

  beforeAll(async () => {
    daemon = await startDaemon();

    transport = new StdioClientTransport({
      command: "node",
      args: ["dist/mcp/index.js"],
      cwd: ROOT_DIR,
      env: {
        ...inheritedEnvironment(),
        DEEPLATCH_DATA_DIR: daemon.dataDir,
        DEEPLATCH_SOCKET_PATH: daemon.socketPath,
        DEEPLATCH_LOG_LEVEL: "error",
      },
      stderr: "pipe",
    });

    client = new Client({
      name: "deeplatch-mcp-e2e-client",
      version: "1.0.0",
    });

    await client.connect(transport);
  }, 40_000);

  afterAll(async () => {
    await transport.close().catch(() => {
      // Best effort transport teardown.
    });
    await daemon.stop();
  });

  it("exposes the full MCP tool set including subscribe/unsubscribe", async () => {
    const result = await client.listTools();
    const names = new Set(result.tools.map((tool) => tool.name));

    for (const required of [
      "start_session",
      "get_session",
      "list_sessions",
      "update_session",
      "delete_session",
      "get_output",
      "wait_for",
      "stop_session",
      "send_input",
      "get_snapshot",
      "list_capabilities",
    ]) {
      expect(names.has(required)).toBe(true);
    }

    expect(names.has("subscribe")).toBe(true);
    expect(names.has("unsubscribe")).toBe(true);
  });

  it("invokes tools end-to-end and returns structured tool errors for invalid params", async () => {
    const id = "mcp-e2e-session";
    const marker = "MCP_HELLO_DEEPLATCH";
    let receivedSessionEvent = false;

    const SessionEventNotificationSchema = z
      .object({
        method: z.literal("notifications/deeplatch/session_event"),
        params: z
          .object({
            sessionId: z.string(),
            type: z.string(),
          })
          .passthrough(),
      })
      .passthrough();

    (client as unknown as { setNotificationHandler: (schema: unknown, handler: (notification: any) => void) => void }).setNotificationHandler(
      SessionEventNotificationSchema,
      (notification: { params: { sessionId: string } }) => {
        if (notification.params.sessionId === id) {
          receivedSessionEvent = true;
        }
      },
    );

    const startResult = await client.callTool(
      {
        name: "start_session",
        arguments: {
          id,
          command: unixOrWindowsCommand(`sleep 1; echo ${marker}`, `Start-Sleep -Seconds 1; Write-Output ${marker}`),
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(startResult)).not.toBe(true);

    const subscribeResult = await client.callTool(
      {
        name: "subscribe",
        arguments: {
          session_id: id,
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(subscribeResult)).not.toBe(true);

    const waitResult = await client.callTool(
      {
        name: "wait_for",
        arguments: {
          session_id: id,
          pattern: marker,
          timeout_ms: 10_000,
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(waitResult)).not.toBe(true);

    const waitStructured = asStructured<{ matched: boolean }>(waitResult);
    expect(waitStructured.matched).toBe(true);
    await waitForCondition(async () => receivedSessionEvent, 5_000);

    const unsubscribeResult = await client.callTool(
      {
        name: "unsubscribe",
        arguments: {
          session_id: id,
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(unsubscribeResult)).not.toBe(true);

    const invalidResult = await client.callTool(
      {
        name: "start_session",
        arguments: {
          id: "missing-command",
        },
      },
      CallToolResultSchema,
    );

    expect(isToolError(invalidResult)).toBe(true);
    expect(toolText(invalidResult).length).toBeGreaterThan(0);
  });
});
