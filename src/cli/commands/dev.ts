import type { Command } from "commander";
import { registerAsyncAction } from "./common.js";

export function registerDevCommand(program: Command): void {
  const command = program.command("dev").description("Run daemon in foreground (verbose)");

  registerAsyncAction(command, async () => {
    process.env.DEEPLATCH_LOG_LEVEL = process.env.DEEPLATCH_LOG_LEVEL ?? "debug";
    await import("../../daemon/index.js");

    await new Promise<void>(() => {
      // Keep process alive while daemon runs.
    });
  });
}
