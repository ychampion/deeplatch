import type { Command } from "commander";
import { registerAsyncAction, withClient } from "./common.js";

export function registerGetCommand(program: Command): void {
  const command = program.command("get").description("Get a session by ID").argument("<id>");

  registerAsyncAction(command, async (id: string) => {
    const session = await withClient((client) => client.getSession(id));
    process.stdout.write(`${JSON.stringify(session, null, 2)}\n`);
  });
}
