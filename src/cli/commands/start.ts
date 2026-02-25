import { randomBytes } from "node:crypto";
import type { Command } from "commander";
import { registerAsyncAction, withClient } from "./common.js";

function generateCliSessionId(): string {
  const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, "");
  const suffix = randomBytes(3).toString("hex");
  return `cli-${timestamp}-${suffix}`;
}

export function registerStartCommand(program: Command): void {
  const command = program
    .command("start")
    .description("Start a new session")
    .argument("<command...>")
    .option("--id <id>", "session ID")
    .option("--no-output-timeout-ms <ms>", "no-output timeout in milliseconds", (value) => Number(value));

  registerAsyncAction(command, async (commandParts: string[], options: { id?: string; noOutputTimeoutMs?: number }) => {
    const commandString = commandParts.join(" ");
    const id = options.id ?? generateCliSessionId();

    const session = await withClient((client) =>
      client.startSession({
        id,
        command: commandString,
        noOutputTimeoutMs: options.noOutputTimeoutMs,
      }),
    );

    process.stdout.write(`${JSON.stringify(session, null, 2)}\n`);
  });
}
