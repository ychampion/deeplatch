import type { Command } from "commander";
import { registerAsyncAction, withClient } from "./common.js";

export function registerPingCommand(program: Command): void {
  const command = program.command("ping").description("Ping the DeepLatch daemon");

  registerAsyncAction(command, async () => {
    const result = await withClient((client) => client.ping());
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });
}
