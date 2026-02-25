import type { Command } from "commander";
import { registerAsyncAction, withClient } from "./common.js";

export function registerKillCommand(program: Command): void {
  const command = program
    .command("kill")
    .description("Force kill a running session")
    .argument("<id>");

  registerAsyncAction(command, async (id: string) => {
    const result = await withClient((client) => client.stopSession(id, "SIGKILL"));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });
}
