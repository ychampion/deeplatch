import type { Command } from "commander";
import { generateCliSessionId } from "../session-id.js";
import { collectOption, parseJsonObject, parseKeyValueEntries, registerAsyncAction, withClient } from "./common.js";

export function registerStartCommand(program: Command): void {
  const command = program
    .command("start")
    .description("Start a new session")
    .argument("<command...>")
    .option("--id <id>", "session ID")
    .option("--cwd <cwd>", "working directory for the session")
    .option("--shell <shell>", "explicit shell executable")
    .option("--env <key=value>", "environment variable override", collectOption, [])
    .option("--tag <key=value>", "session tag", collectOption, [])
    .option("--metadata <json>", "session metadata as a JSON object")
    .option("--correlation-id <id>", "correlation ID for emitted events")
    .option("--no-output-timeout-ms <ms>", "no-output timeout in milliseconds", (value) => Number(value))
    .option("--stall-threshold-ms <ms>", "stall threshold in milliseconds for get_context", (value) => Number(value))
    .option("--verify-exit <code>", "required exit code for contract verification", (value) => Number(value))
    .option("--verify-file <path>", "required output file for contract verification", collectOption, [])
    .option("--verify-pattern <regex>", "required output pattern for contract verification")
    .option("--verify-http <url>", "required 200 health endpoint for contract verification")
    .option("--verify-command <command>", "required follow-up shell command that must exit 0")
    .option("--then <command>", "start this command automatically after a zero-exit session")
    .option("--then-id <id>", "session ID for the chained command");

  registerAsyncAction(
    command,
    async (
      commandParts: string[],
      options: {
        id?: string;
        cwd?: string;
        shell?: string;
        env?: string[];
        tag?: string[];
        metadata?: string;
        correlationId?: string;
        noOutputTimeoutMs?: number;
        stallThresholdMs?: number;
        verifyExit?: number;
        verifyFile?: string[];
        verifyPattern?: string;
        verifyHttp?: string;
        verifyCommand?: string;
        then?: string;
        thenId?: string;
      },
    ) => {
      const commandString = commandParts.join(" ");
      const id = options.id ?? generateCliSessionId();
      const env = parseKeyValueEntries(options.env, "--env");
      const tags = parseKeyValueEntries(options.tag, "--tag");
      const metadata = parseJsonObject(options.metadata, "--metadata");

      const session = await withClient((client) =>
        client.startSession({
          id,
          command: commandString,
          cwd: options.cwd,
          shell: options.shell,
          env,
          tags,
          metadata,
          correlationId: options.correlationId,
          noOutputTimeoutMs: options.noOutputTimeoutMs,
          stallThresholdMs: options.stallThresholdMs,
          contract:
            options.verifyExit !== undefined
            || (options.verifyFile?.length ?? 0) > 0
            || options.verifyPattern
            || options.verifyHttp
            || options.verifyCommand
              ? {
                  exit_code: options.verifyExit,
                  file_exists: options.verifyFile?.length ? options.verifyFile : undefined,
                  pattern_matched: options.verifyPattern,
                  http_healthy: options.verifyHttp,
                  command: options.verifyCommand,
                }
              : undefined,
          chain: options.then
            ? {
                onSuccess: {
                  id: options.thenId,
                  command: options.then,
                },
              }
            : undefined,
        }),
      );

      process.stdout.write(`${JSON.stringify(session, null, 2)}\n`);
    },
  );
}
