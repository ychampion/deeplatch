import type { Command } from "commander";
import type { Session } from "../../shared/types.js";
import { registerAsyncAction, withClient } from "./common.js";

function printTable(sessions: Session[]): void {
  if (sessions.length === 0) {
    process.stdout.write("No sessions found.\n");
    return;
  }

  const headers = ["ID", "STATUS", "FAILURE", "PID", "STARTED"];
  const rows = sessions.map((session) => [
    session.id,
    session.status,
    session.failureReason,
    session.pid ? String(session.pid) : "-",
    session.startedAt,
  ]);

  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => row[index]!.length)),
  );

  const render = (columns: string[]): string =>
    columns
      .map((column, index) => column.padEnd(widths[index]!))
      .join("  ");

  process.stdout.write(`${render(headers)}\n`);
  process.stdout.write(`${render(widths.map((width) => "-".repeat(width)))}\n`);
  for (const row of rows) {
    process.stdout.write(`${render(row)}\n`);
  }
}

export function registerListCommand(program: Command): void {
  const command = program
    .command("list")
    .description("List sessions")
    .option("-s, --status <status>", "filter by status")
    .option("--tag <tag>", "filter by tag name")
    .option("--json", "print JSON output", false);

  registerAsyncAction(
    command,
    async (options: { status?: Session["status"]; tag?: string; json?: boolean }) => {
      const sessions = await withClient((client) => client.listSessions({ status: options.status, tag: options.tag }));

      if (options.json) {
        process.stdout.write(`${JSON.stringify(sessions, null, 2)}\n`);
        return;
      }

      printTable(sessions);
    },
  );
}
