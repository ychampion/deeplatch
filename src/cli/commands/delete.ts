import type { Command } from "commander";
import { registerAsyncAction, withClient } from "./common.js";

export function registerDeleteCommand(program: Command): void {
  const command = program
    .command("delete")
    .description("Delete a session record")
    .argument("<id>");

  registerAsyncAction(command, async (id: string) => {
    const result = await withClient((client) => client.deleteSession(id));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });
}
