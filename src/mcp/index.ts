import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DeepLatchClient } from "../api/client.js";
import { createMcpServer } from "./server.js";

async function main(): Promise<void> {
  const client = new DeepLatchClient();
  await client.connect();

  const { server, runtime } = createMcpServer(client);
  const transport = new StdioServerTransport();

  const shutdown = async (): Promise<void> => {
    await runtime.close().catch(() => {
      // Best effort subscription teardown.
    });

    await server.close().catch(() => {
      // Best effort shutdown.
    });
    client.disconnect();
  };

  process.on("SIGINT", () => {
    void shutdown().finally(() => process.exit(0));
  });

  process.on("SIGTERM", () => {
    void shutdown().finally(() => process.exit(0));
  });

  await server.connect(transport);
}

void main().catch((error) => {
  process.stderr.write(`mcp start failed: ${error instanceof Error ? error.message : "unknown"}\n`);
  process.exit(1);
});
