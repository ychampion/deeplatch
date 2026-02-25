import type { Command } from "commander";
import { registerAsyncAction, withClient } from "./common.js";

export function registerInputCommand(program: Command): void {
  const command = program
    .command("input")
    .description("Send stdin to a running session")
    .argument("<id>")
    .argument("<input>");

  registerAsyncAction(command, async (id: string, input: string) => {
    const result = await withClient((client) => client.sendInput(id, input));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });
}
