import readline from "node:readline";
import { DeepLatchClient } from "../api/client.js";
import { DeepLatchMcpServer } from "./server.js";

async function main(): Promise<void> {
  const client = new DeepLatchClient();
  await client.connect();

  const server = new DeepLatchMcpServer(client);

  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false,
  });

  rl.on("line", (line) => {
    void (async () => {
      try {
        const message = JSON.parse(line) as {
          id?: number | string;
          method: "tools/list" | "tools/call";
          params?: { name?: string; args?: unknown };
        };

        if (message.method === "tools/list") {
          process.stdout.write(
            `${JSON.stringify({ id: message.id ?? null, result: { tools: server.listTools() } })}\n`,
          );
          return;
        }

        if (message.method === "tools/call") {
          const name = message.params?.name;
          if (!name) {
            throw new Error("Missing tool name");
          }

          const result = await server.callTool(name, message.params?.args ?? {});
          process.stdout.write(`${JSON.stringify({ id: message.id ?? null, result })}\n`);
          return;
        }

        throw new Error(`Unsupported method: ${message.method}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown error";
        process.stdout.write(`${JSON.stringify({ error: message })}\n`);
      }
    })();
  });
}

void main().catch((error) => {
  process.stderr.write(`mcp start failed: ${error instanceof Error ? error.message : "unknown"}\n`);
  process.exit(1);
});
