import type { Command } from "commander";
import { DeepLatchClient } from "../../api/client.js";

export async function withClient<T>(fn: (client: DeepLatchClient) => Promise<T>): Promise<T> {
  const client = new DeepLatchClient();
  try {
    return await fn(client);
  } finally {
    client.disconnect();
  }
}

export function registerAsyncAction<T>(
  command: Command,
  handler: (...args: any[]) => Promise<T>,
): void {
  command.action(async (...args) => {
    try {
      await handler(...args);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      process.stderr.write(`${message}\n`);
      process.exitCode = 1;
    }
  });
}
