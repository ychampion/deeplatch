import type { Command } from "commander";
import type { SessionContext } from "../../shared/types.js";
import { registerAsyncAction, withClient } from "./common.js";

function formatContext(context: SessionContext): string {
  const lines: string[] = [
    `Session: ${context.sessionId}`,
    `Status: ${context.status}`,
    `Sequence: ${context.sinceSequence} -> ${context.currentSequence}`,
    `Contract: ${context.contractStatus ?? "none"}`,
    `Conventions: ${context.conventionsLoaded ? "loaded" : "not loaded"}`,
  ];

  if (context.conventionSources.length > 0) {
    lines.push(`Convention sources: ${context.conventionSources.join(", ")}`);
  }

  lines.push(`Current blocker: ${context.currentBlocker ?? "none"}`);

  if (context.lastMeaningfulOutput) {
    lines.push(
      `Last meaningful output: [${context.lastMeaningfulOutput.sequence}] ${context.lastMeaningfulOutput.line}`,
    );
  } else {
    lines.push("Last meaningful output: none");
  }

  if (context.incidents.length > 0) {
    lines.push("Incidents:");
    for (const incident of context.incidents) {
      lines.push(`- [${incident.sequence}] ${incident.type}: ${incident.message}`);
      if (incident.evidence.trim().length > 0) {
        lines.push(`    ${incident.evidence}`);
      }
    }
  } else {
    lines.push("Incidents: none");
  }

  if (context.recentLines.length > 0) {
    lines.push("Recent tail:");
    for (const line of context.recentLines) {
      lines.push(`  ${line}`);
    }
  } else {
    lines.push("Recent tail: none");
  }

  return lines.join("\n");
}

export function registerContextCommand(program: Command): void {
  const command = program
    .command("context")
    .description("Show compact runtime context for a session")
    .argument("<id>")
    .option("--since <sequence>", "only analyze output after this sequence", (value) => Number(value))
    .option("--json", "emit the structured context JSON");

  registerAsyncAction(command, async (id: string, options: { since?: number; json?: boolean }) => {
    const context = await withClient((client) => client.getSessionContext(id, options.since));

    if (options.json) {
      process.stdout.write(`${JSON.stringify(context, null, 2)}\n`);
      return;
    }

    process.stdout.write(`${formatContext(context)}\n`);
  });
}
