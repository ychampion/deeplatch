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
      let lastSequence = 0;
      const seenSequences = new Set<number>();

      const printLine = (sequence: number, line: string): void => {
        if (seenSequences.has(sequence)) {
          return;
        }

        seenSequences.add(sequence);
        lastSequence = Math.max(lastSequence, sequence);
        process.stdout.write(`${sequence}: ${line}\n`);
      };

      const initialOutput = await client.getOutput(id, undefined, options.count);
      for (const line of initialOutput) {
        printLine(line.sequence, line.line);
      }

      lastSequence = initialOutput[initialOutput.length - 1]?.sequence ?? 0;

      if (!options.follow) {
        return;
      }

      const initialSession = await client.getSession(id);
      if (initialSession.status !== "running") {
        return;
      }

      await new Promise<void>(async (resolve) => {
        let cleanedUp = false;
        let unsubscribe = (): void => {
          // Replaced after subscribe completes.
        };

        const cleanup = (): void => {
          if (cleanedUp) {
            return;
          }

          cleanedUp = true;
          unsubscribe();
          process.off("SIGINT", onSignal);
          process.off("SIGTERM", onSignal);
          resolve();
        };

        const onSignal = (): void => {
          cleanup();
        };

        unsubscribe = await client.subscribe(id, (event) => {
          if (!event) {
            return;
          }

          if (event.type === "stdout" || event.type === "stderr") {
            printLine(event.sequence, event.data);
          }

          if (event.type === "exit") {
            printLine(event.sequence, event.data);
            cleanup();
          }
        });

        const replay = await client.getOutput(id, lastSequence);
        for (const line of replay) {
          printLine(line.sequence, line.line);
        }

        const latestSession = await client.getSession(id);

        process.on("SIGINT", onSignal);
        process.on("SIGTERM", onSignal);

        if (latestSession.status !== "running") {
          cleanup();
        }
      });
    } finally {
      client.disconnect();
    }
  });
}
