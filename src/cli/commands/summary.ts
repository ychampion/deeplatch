import type { Command } from "commander";
import { registerAsyncAction, withClient } from "./common.js";

export function registerSummaryCommand(program: Command): void {
  const command = program
    .command("summary")
    .description("Summarize session output into a compact debugging context")
    .argument("<id>")
    .option("--tail <count>", "number of tail lines to attach", (value) => Number(value))
    .option("--json", "emit the structured summary JSON");

  registerAsyncAction(command, async (id: string, options: { tail?: number; json?: boolean }) => {
    const summary = await withClient((client) => client.getSessionSummary(id, options.tail));
    if (options.json) {
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      return;
    }

    const tail = summary.tail.map((line) => `  ${String(line.sequence).padStart(4, " ")} | ${line.line}`);
    const output = [summary.headline, summary.summary, ...(tail.length > 0 ? ["Tail:", ...tail] : [])].join("\n");
    process.stdout.write(`${output}\n`);
  });
}
