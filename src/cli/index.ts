#!/usr/bin/env node
import { Command } from "commander";
import { registerDeleteCommand } from "./commands/delete.js";
import { registerDevCommand } from "./commands/dev.js";
import { registerInputCommand } from "./commands/input.js";
import { registerKillCommand } from "./commands/kill.js";
import { registerListCommand } from "./commands/list.js";
import { registerLogsCommand } from "./commands/logs.js";
import { registerSnapshotCommand } from "./commands/snapshot.js";
import { registerStartCommand } from "./commands/start.js";
import { registerStopCommand } from "./commands/stop.js";
import { registerWaitForCommand } from "./commands/wait-for.js";

const program = new Command();

program.name("deeplatch").description("DeepLatch CLI").version("0.1.0");

registerStartCommand(program);
registerStopCommand(program);
registerKillCommand(program);
registerListCommand(program);
registerLogsCommand(program);
registerWaitForCommand(program);
registerInputCommand(program);
registerSnapshotCommand(program);
registerDeleteCommand(program);
registerDevCommand(program);

void program.parseAsync(process.argv);
