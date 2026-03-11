import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod/v4";
import { writeFile } from "node:fs/promises";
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
      args: ["dist/cli/index.js", "mcp"],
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
      "get_context",
      "get_session_summary",
      "get_resources",
      "find_resource",
      "wait_for",
      "stop_session",
      "send_input",
      "acquire_session",
      "observe_session",
      "release_session",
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

    const toolsResult = await client.listTools();
    const startTool = toolsResult.tools.find((tool) => tool.name === "start_session");
    const startChainProps = ((startTool?.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties?.chain as {
      properties?: Record<string, unknown>;
    } | undefined)?.properties?.onSuccess as { properties?: Record<string, unknown> } | undefined;

    expect(startChainProps?.properties?.correlationId).toMatchObject({ type: "string" });
    expect(startChainProps?.properties?.stallThresholdMs).toMatchObject({ type: "integer" });
    expect(startChainProps?.properties?.contract).toMatchObject({
      type: "object",
      properties: {
        exit_code: { type: "integer" },
        file_exists: { type: "array", items: { type: "string" } },
        pattern_matched: { type: "string" },
        http_healthy: { type: "string" },
        command: { type: "string" },
      },
    });
    expect((startTool?.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties?.chain_on_success_command).toMatchObject({ type: "string" });
    expect((startTool?.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties?.chain_on_success_id).toMatchObject({ type: "string" });
    expect((startTool?.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties?.chain_on_success_correlation_id).toMatchObject({ type: "string" });
    expect((startTool?.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties?.chain_on_success_contract).toMatchObject({
      type: "object",
      properties: {
        exit_code: { type: "integer" },
        file_exists: { type: "array", items: { type: "string" } },
        pattern_matched: { type: "string" },
        http_healthy: { type: "string" },
        command: { type: "string" },
      },
    });
    expect((startTool?.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties?.chain_on_success_stall_threshold_ms).toMatchObject({
      type: "integer",
    });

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

    const summaryResult = await client.callTool(
      {
        name: "get_session_summary",
        arguments: {
          session_id: id,
          tail_lines: 5,
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(summaryResult)).not.toBe(true);
    expect(toolText(summaryResult)).toContain(id);

    const contextResult = await client.callTool(
      {
        name: "get_context",
        arguments: {
          session_id: id,
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(contextResult)).not.toBe(true);
    expect(toolText(contextResult)).toContain(id);

    const resourcesResult = await client.callTool(
      {
        name: "get_resources",
        arguments: {},
      },
      CallToolResultSchema,
    );
    expect(isToolError(resourcesResult)).not.toBe(true);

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

  it("passes chained session correlation, contract, and stall threshold through MCP", async () => {
    const parentId = "mcp-chain-parent";
    const childId = "mcp-chain-child";
    const childMarker = "MCP_CHAIN_CHILD_OK";
    const childCorrelationId = "mcp-chain-correlation";
    const childStallThresholdMs = 1_234;

    const chainStart = await client.callTool(
      {
        name: "start_session",
        arguments: {
          id: parentId,
          command: unixOrWindowsCommand("exit 0", "exit 0"),
          chain: {
            onSuccess: {
              id: childId,
              command: unixOrWindowsCommand(`echo ${childMarker}`, `Write-Output ${childMarker}`),
              correlationId: childCorrelationId,
              contract: {
                exit_code: 0,
                pattern_matched: childMarker,
              },
              stallThresholdMs: childStallThresholdMs,
            },
          },
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(chainStart)).not.toBe(true);

    await waitForCondition(async () => {
      const childResult = await client.callTool(
        {
          name: "get_session",
          arguments: { id: childId },
        },
        CallToolResultSchema,
      );
      if (isToolError(childResult)) {
        return false;
      }

      const child = asStructured<{
        status?: string;
        contractStatus?: string | null;
      }>(childResult);
      return child.status === "exited" && child.contractStatus === "verified";
    }, 10_000);

    const childResult = await client.callTool(
      {
        name: "get_session",
        arguments: { id: childId },
      },
      CallToolResultSchema,
    );
    expect(isToolError(childResult)).not.toBe(true);
    expect(asStructured<{
      id?: string;
      spawnedBySessionId?: string;
      correlationId?: string;
      stallThresholdMs?: number;
      contractStatus?: string | null;
    }>(childResult)).toMatchObject({
      id: childId,
      spawnedBySessionId: parentId,
      correlationId: childCorrelationId,
      stallThresholdMs: childStallThresholdMs,
      contractStatus: "verified",
    });
  });

  it("passes legacy flat chained session fields through MCP", async () => {
    const parentId = "mcp-flat-chain-parent";
    const childId = "mcp-flat-chain-child";
    const childMarker = "MCP_FLAT_CHAIN_CHILD_OK";
    const childCorrelationId = "mcp-flat-chain-correlation";
    const childStallThresholdMs = 2_345;

    const chainStart = await client.callTool(
      {
        name: "start_session",
        arguments: {
          id: parentId,
          command: unixOrWindowsCommand("exit 0", "exit 0"),
          chain_on_success_command: unixOrWindowsCommand(`echo ${childMarker}`, `Write-Output ${childMarker}`),
          chain_on_success_id: childId,
          chain_on_success_correlation_id: childCorrelationId,
          chain_on_success_contract: {
            exit_code: 0,
            pattern_matched: childMarker,
          },
          chain_on_success_stall_threshold_ms: childStallThresholdMs,
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(chainStart)).not.toBe(true);

    await waitForCondition(async () => {
      const childResult = await client.callTool(
        {
          name: "get_session",
          arguments: { id: childId },
        },
        CallToolResultSchema,
      );
      if (isToolError(childResult)) {
        return false;
      }

      const child = asStructured<{
        status?: string;
        contractStatus?: string | null;
      }>(childResult);
      return child.status === "exited" && child.contractStatus === "verified";
    }, 10_000);

    const childResult = await client.callTool(
      {
        name: "get_session",
        arguments: { id: childId },
      },
      CallToolResultSchema,
    );
    expect(isToolError(childResult)).not.toBe(true);
    expect(asStructured<{
      id?: string;
      spawnedBySessionId?: string;
      correlationId?: string;
      stallThresholdMs?: number;
      contractStatus?: string | null;
    }>(childResult)).toMatchObject({
      id: childId,
      spawnedBySessionId: parentId,
      correlationId: childCorrelationId,
      stallThresholdMs: childStallThresholdMs,
      contractStatus: "verified",
    });
  });

  it("verifies contracts, resource ownership, and leases through MCP tools", async () => {
    const contractId = "mcp-contract-session";
    const contractMarker = "MCP_CONTRACT_OK";

    const contractStart = await client.callTool(
      {
        name: "start_session",
        arguments: {
          id: contractId,
          command: unixOrWindowsCommand(`echo ${contractMarker}`, `Write-Output ${contractMarker}`),
          contract: {
            exit_code: 0,
            pattern_matched: contractMarker,
          },
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(contractStart)).not.toBe(true);

    await waitForCondition(async () => {
      const sessionResult = await client.callTool(
        {
          name: "get_session",
          arguments: { id: contractId },
        },
        CallToolResultSchema,
      );
      const session = asStructured<{ status?: string; contractStatus?: string | null }>(sessionResult);
      return session.status === "exited" && session.contractStatus === "verified";
    }, 5_000);

    const resourceId = "mcp-resource-session";
    const port = 48111;
    const readyMarker = `RESOURCE_READY_${port}`;
    const resourceScriptPath = path.join(daemon.dataDir, `resource-server-${port}.cjs`);
    await writeFile(
      resourceScriptPath,
      `const http = require("node:http");\nconst server = http.createServer((_, res) => res.end("ok"));\nserver.listen(${port}, "127.0.0.1", () => console.log("${readyMarker}"));\nsetInterval(() => {}, 1000);\n`,
      "utf8",
    );
    const resourceCommand = unixOrWindowsCommand(
      `node "${resourceScriptPath}"`,
      `node "${resourceScriptPath}"`,
    );

    const resourceStart = await client.callTool(
      {
        name: "start_session",
        arguments: {
          id: resourceId,
          command: resourceCommand,
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(resourceStart)).not.toBe(true);

    const leaseResult = await client.callTool(
      {
        name: "acquire_session",
        arguments: {
          session_id: resourceId,
          ttl_ms: 60_000,
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(leaseResult)).not.toBe(true);
    expect(asStructured<{ granted?: boolean }>(leaseResult).granted).toBe(true);

    const observeResult = await client.callTool(
      {
        name: "observe_session",
        arguments: {
          session_id: resourceId,
          ttl_ms: 60_000,
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(observeResult)).not.toBe(true);
    expect(asStructured<{ granted?: boolean }>(observeResult).granted).toBe(true);

    const readyResult = await client.callTool(
      {
        name: "wait_for",
        arguments: {
          session_id: resourceId,
          pattern: readyMarker,
          timeout_ms: 10_000,
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(readyResult)).not.toBe(true);
    expect(asStructured<{ matched?: boolean }>(readyResult).matched).toBe(true);

    await waitForCondition(async () => {
      const findResult = await client.callTool(
        {
          name: "find_resource",
          arguments: { port },
        },
        CallToolResultSchema,
      );
      const resource = asStructured<{ sessionId?: string; status?: string }>(findResult);
      return resource.sessionId === resourceId && resource.status === "open";
    }, 12_000, 250);

    const releaseResult = await client.callTool(
      {
        name: "release_session",
        arguments: {
          session_id: resourceId,
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(releaseResult)).not.toBe(true);
    expect(asStructured<{ released?: boolean }>(releaseResult).released).toBe(true);

    const stopResult = await client.callTool(
      {
        name: "stop_session",
        arguments: {
          session_id: resourceId,
        },
      },
      CallToolResultSchema,
    );
    expect(isToolError(stopResult)).not.toBe(true);
  }, 20_000);
});
