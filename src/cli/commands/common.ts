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

export function collectOption(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

export function parseKeyValueEntries(entries: string[] | undefined, optionName: string): Record<string, string> | undefined {
  if (!entries || entries.length === 0) {
    return undefined;
  }

  const result: Record<string, string> = {};

  for (const entry of entries) {
    const separatorIndex = entry.indexOf("=");
    if (separatorIndex <= 0 || separatorIndex === entry.length - 1) {
      throw new Error(`${optionName} must be provided as key=value`);
    }

    const key = entry.slice(0, separatorIndex).trim();
    const value = entry.slice(separatorIndex + 1);
    if (key.length === 0) {
      throw new Error(`${optionName} key cannot be empty`);
    }

    result[key] = value;
  }

  return result;
}

export function parseJsonObject(value: string | undefined, optionName: string): Record<string, unknown> | undefined {
  if (!value) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${optionName} must be valid JSON`);
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${optionName} must be a JSON object`);
  }

  return parsed as Record<string, unknown>;
}
