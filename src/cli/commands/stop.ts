import type { Command } from "commander";
import { registerAsyncAction, withClient } from "./common.js";

export function registerStopCommand(program: Command): void {
  const command = program
    .command("stop")
    .description("Stop a running session")
    .argument("<id>")
    .option("--signal <signal>", "signal to send", "SIGTERM");

  registerAsyncAction(command, async (id: string, options: { signal?: string }) => {
    const result = await withClient((client) => client.stopSession(id, options.signal));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });
}
