import type { Command } from "commander";
import { registerAsyncAction } from "./common.js";

export function registerMcpCommand(program: Command): void {
  const command = program.command("mcp").description("Run the DeepLatch MCP stdio server");

  registerAsyncAction(command, async () => {
    await import("../../mcp/index.js");

    await new Promise<void>(() => {
      // Keep the CLI process attached to stdio while the MCP server runs.
    });
  });
}
