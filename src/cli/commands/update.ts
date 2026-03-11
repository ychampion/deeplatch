import type { Command } from "commander";
import { collectOption, parseJsonObject, parseKeyValueEntries, registerAsyncAction, withClient } from "./common.js";

export function registerUpdateCommand(program: Command): void {
  const command = program
    .command("update")
    .description("Update session tags and metadata")
    .argument("<id>")
    .option("--tag <key=value>", "session tag", collectOption, [])
    .option("--metadata <json>", "session metadata as a JSON object");

  registerAsyncAction(command, async (id: string, options: { tag?: string[]; metadata?: string }) => {
    const tags = parseKeyValueEntries(options.tag, "--tag");
    const metadata = parseJsonObject(options.metadata, "--metadata");

    const session = await withClient((client) =>
      client.updateSession(id, {
        ...(tags ? { tags } : {}),
        ...(metadata ? { metadata } : {}),
      }),
    );

    process.stdout.write(`${JSON.stringify(session, null, 2)}\n`);
  });
}
