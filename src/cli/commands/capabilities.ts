import type { Command } from "commander";
import { registerAsyncAction, withClient } from "./common.js";

export function registerCapabilitiesCommand(program: Command): void {
  const command = program.command("capabilities").description("Show daemon capabilities");

  registerAsyncAction(command, async () => {
    const capabilities = await withClient((client) => client.getCapabilities());
    process.stdout.write(`${JSON.stringify(capabilities, null, 2)}\n`);
  });
}
