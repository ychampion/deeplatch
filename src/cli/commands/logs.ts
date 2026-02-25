import type { Command } from "commander";
import { DeepLatchClient } from "../../api/client.js";
import { registerAsyncAction } from "./common.js";

function formatLine(line: { sequence: number; line: string }): string {
  return `${line.sequence}: ${line.line}`;
}

export function registerLogsCommand(program: Command): void {
  const command = program
    .command("logs")
    .description("Read session logs")
    .argument("<id>")
    .option("-n, --count <count>", "number of lines", (value) => Number(value))
    .option("-f, --follow", "follow output", false);

  registerAsyncAction(command, async (id: string, options: { count?: number; follow?: boolean }) => {
    const client = new DeepLatchClient();

    try {
      const output = await client.getOutput(id, undefined, options.count);
      for (const line of output) {
        process.stdout.write(`${formatLine(line)}\n`);
      }

      if (!options.follow) {
        return;
      }

      await new Promise<void>(async (resolve) => {
        const unsubscribe = await client.subscribe(id, (event) => {
          if (!event) {
            return;
          }

          if (event.type === "stdout" || event.type === "stderr") {
            process.stdout.write(`${event.sequence}: ${event.data}\n`);
          }

          if (event.type === "exit") {
            process.stdout.write(`${event.sequence}: ${event.data}\n`);
            cleanup();
          }
        });

        const cleanup = (): void => {
          unsubscribe();
          process.off("SIGINT", onSignal);
          process.off("SIGTERM", onSignal);
          resolve();
        };

        const onSignal = (): void => {
          cleanup();
        };

        process.on("SIGINT", onSignal);
        process.on("SIGTERM", onSignal);
      });
    } finally {
      client.disconnect();
    }
  });
}
