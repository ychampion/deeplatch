import type { Command } from "commander";
import { registerAsyncAction, withClient } from "./common.js";

export function registerWaitForCommand(program: Command): void {
  const command = program
    .command("wait-for")
    .description("Wait for a regex pattern in session output")
    .argument("<id>")
    .requiredOption("--pattern <pattern>", "regex pattern")
    .option("--timeout-ms <timeoutMs>", "timeout in milliseconds", (value) => Number(value))
    .option("--flags <flags>", "regex flags");

  registerAsyncAction(command, async (id: string, options: { pattern: string; timeoutMs?: number; flags?: string }) => {
    const result = await withClient((client) =>
      client.waitForSession(id, options.pattern, options.timeoutMs, options.flags),
    );

    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });
}
