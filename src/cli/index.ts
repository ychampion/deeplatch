#!/usr/bin/env node
import { Command } from "commander";
import { registerCapabilitiesCommand } from "./commands/capabilities.js";
import { registerContextCommand } from "./commands/context.js";
import { registerDaemonCommand } from "./commands/daemon.js";
import { registerDeleteCommand } from "./commands/delete.js";
import { registerDevCommand } from "./commands/dev.js";
import { registerGetCommand } from "./commands/get.js";
import { registerInputCommand } from "./commands/input.js";
import { registerInstallCommand } from "./commands/install.js";
import { registerKillCommand } from "./commands/kill.js";
import { registerListCommand } from "./commands/list.js";
import { registerLogsCommand } from "./commands/logs.js";
import { registerMcpCommand } from "./commands/mcp.js";
import { registerPingCommand } from "./commands/ping.js";
import { registerPruneCommand } from "./commands/prune.js";
import { registerReplCommand, runReplCommand } from "./commands/repl.js";
import { registerSnapshotCommand } from "./commands/snapshot.js";
import { registerStartCommand } from "./commands/start.js";
import { registerSummaryCommand } from "./commands/summary.js";
import { registerStopCommand } from "./commands/stop.js";
import { registerUpdateCommand } from "./commands/update.js";
import { registerWaitForCommand } from "./commands/wait-for.js";
import { DEEPLATCH_VERSION } from "../shared/version.js";

const program = new Command();

program
  .name("deeplatch")
  .description("DeepLatch CLI — run without args to open the REPL")
  .version(DEEPLATCH_VERSION);

registerStartCommand(program);
registerSummaryCommand(program);
registerContextCommand(program);
registerDaemonCommand(program);
registerStopCommand(program);
registerKillCommand(program);
registerGetCommand(program);
registerUpdateCommand(program);
registerListCommand(program);
registerLogsCommand(program);
registerMcpCommand(program);
registerWaitForCommand(program);
registerInputCommand(program);
registerInstallCommand(program);
registerSnapshotCommand(program);
registerPruneCommand(program);
registerCapabilitiesCommand(program);
registerPingCommand(program);
registerDeleteCommand(program);
registerDevCommand(program);
registerReplCommand(program);

async function main(): Promise<void> {
  if (process.argv.length <= 2) {
    try {
      await runReplCommand();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      process.stderr.write(`${message}\n`);
      process.exitCode = 1;
    }
    return;
  }

  await program.parseAsync(process.argv);
}

void main();
