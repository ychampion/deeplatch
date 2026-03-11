import type { Command } from "commander";
import { registerAsyncAction, withClient } from "./common.js";

export function registerPruneCommand(program: Command): void {
  const command = program
    .command("prune")
    .description("Delete non-running sessions that are past retention")
    .option("--all", "delete all non-running sessions regardless of age", false)
    .option("--dry-run", "show what would be deleted without deleting", false);

  registerAsyncAction(command, async (options: { all?: boolean; dryRun?: boolean }) => {
    const result = await withClient((client) => client.pruneSessions({ all: options.all, dryRun: options.dryRun }));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });
}
