import type { Command } from "commander";
import { registerAsyncAction, withClient } from "./common.js";

export function registerSnapshotCommand(program: Command): void {
  const command = program
    .command("snapshot")
    .description("Show all sessions and host state")
    .option("--pretty", "pretty print JSON", true);

  registerAsyncAction(command, async (options: { pretty?: boolean }) => {
    const snapshot = await withClient((client) => client.getSnapshot());
    if (options.pretty ?? true) {
      process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
      return;
    }

    process.stdout.write(`${JSON.stringify(snapshot)}\n`);
  });
}
