export type ParsedSlashCommand =
  | { type: "help" }
  | {
      type: "start";
      command: string;
      id?: string;
      chain?: { onSuccess: { id?: string; command: string } };
      contract?: {
        exit_code?: number;
        file_exists?: string[];
        pattern_matched?: string;
        http_healthy?: string;
        command?: string;
      };
      stallThresholdMs?: number;
    }
  | { type: "stop"; id: string }
  | { type: "kill"; id: string }
  | { type: "delete"; id: string }
  | { type: "list"; runningOnly: boolean }
  | { type: "resources"; port?: number }
  | { type: "logs"; id: string }
  | { type: "summary"; id: string }
  | { type: "wait"; id: string; pattern: string }
  | { type: "input"; id: string; text: string }
  | { type: "snapshot" }
  | { type: "prune"; confirm: boolean }
  | { type: "lease"; id: string }
  | { type: "observe"; id: string }
  | { type: "memory"; action: "show" | "apply" | "init"; id?: string }
  | { type: "init" }
  | { type: "daemon"; action: "start" | "stop" | "status" }
  | { type: "test" }
  | { type: "clear" }
  | { type: "clear-context" }
  | { type: "context"; id?: string }
  | { type: "exit" };

export interface SlashCommandParseOptions {
  activeSessionId?: string;
}

export const HELP_LINES = [
  "/help                     - show all commands",
  "/start <cmd|service-id> [--id <id>] [--then <cmd>] [--then-id <id>] [--verify-*] - start a new session",
  "/stop <id>                - stop session (SIGTERM)",
  "/kill <id>                - kill session (SIGKILL) with confirm",
  "/delete <id>              - delete session with confirm",
  "/list [--running]         - show all sessions as a table",
  "/resources [port]         - show tracked ports or who owns a port",
  "/logs <id>                - stream logs for session, Ctrl+C to stop",
  "/summary <id>             - summarize a session into compact debug context",
  "/wait <id> <pattern>      - wait_for with regex, shows spinner",
  "/input <id> <text>        - send stdin to session",
  "/snapshot                 - show full system snapshot",
  "/prune [--confirm]        - dry-run prune, confirm to execute",
  "/lease <id>               - acquire driver ownership for a session",
  "/observe <id>             - observe a session without taking control",
  "/memory <id>              - show memory proposals for a session",
  "/memory apply <id>        - append proposals into an existing .deeplatch/conventions.md",
  "/memory init              - alias for /init",
  "/init                     - bootstrap .deeplatch/config.json + AGENTS.md",
  "/daemon start|stop|status - daemon lifecycle",
  "/test                     - run live system self-checks",
  "/context [id]             - show runtime context or structured session context",
  "/clear                    - clear screen",
  "/clear-context            - clear the active session context",
  "/exit or /quit            - exit REPL (daemon keeps running)",
];

function tokenize(value: string): string[] {
  const tokens = value.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  return tokens.map((token) => token.replace(/^['"]|['"]$/g, ""));
}

function resolveId(explicitId: string | undefined, activeSessionId: string | undefined, commandName: string): string {
  const resolved = explicitId ?? activeSessionId;
  if (!resolved) {
    throw new Error(`${commandName} requires a session id or active context`);
  }

  return resolved;
}

export function parseSlashCommand(input: string, options: SlashCommandParseOptions): ParsedSlashCommand {
  if (!input.startsWith("/")) {
    throw new Error("Slash commands must start with '/'");
  }

  const body = input.slice(1).trim();
  if (!body) {
    throw new Error("Command is required");
  }

  const tokens = tokenize(body);
  const commandName = tokens.shift()?.toLowerCase();

  switch (commandName) {
    case "help":
      return { type: "help" };
    case "start": {
      let id: string | undefined;
      let thenCommand: string | undefined;
      let thenId: string | undefined;
      let verifyExit: number | undefined;
      const verifyFiles: string[] = [];
      let verifyPattern: string | undefined;
      let verifyHttp: string | undefined;
      let verifyCommand: string | undefined;
      let stallThresholdMs: number | undefined;
      const commandTokens: string[] = [];
      while (tokens.length > 0) {
        const token = tokens.shift()!;
        if (token === "--id") {
          id = tokens.shift();
          continue;
        }
        if (token === "--then") {
          thenCommand = tokens.shift();
          continue;
        }
        if (token === "--then-id") {
          thenId = tokens.shift();
          continue;
        }
        if (token === "--verify-exit") {
          verifyExit = Number(tokens.shift());
          continue;
        }
        if (token === "--verify-file") {
          const file = tokens.shift();
          if (file) verifyFiles.push(file);
          continue;
        }
        if (token === "--verify-pattern") {
          verifyPattern = tokens.shift();
          continue;
        }
        if (token === "--verify-http") {
          verifyHttp = tokens.shift();
          continue;
        }
        if (token === "--verify-command") {
          verifyCommand = tokens.shift();
          continue;
        }
        if (token === "--stall-threshold-ms") {
          stallThresholdMs = Number(tokens.shift());
          continue;
        }
        commandTokens.push(token);
      }

      const command = commandTokens.join(" ").trim();
      if (!command) {
        throw new Error("/start requires a command");
      }

      return {
        type: "start",
        command,
        id,
        contract:
          verifyExit !== undefined || verifyFiles.length > 0 || verifyPattern || verifyHttp || verifyCommand
            ? {
                exit_code: verifyExit,
                file_exists: verifyFiles.length > 0 ? verifyFiles : undefined,
                pattern_matched: verifyPattern,
                http_healthy: verifyHttp,
                command: verifyCommand,
              }
            : undefined,
        stallThresholdMs,
        chain: thenCommand
          ? {
              onSuccess: {
                id: thenId,
                command: thenCommand,
              },
            }
          : undefined,
      };
    }
    case "stop":
      return { type: "stop", id: resolveId(tokens[0], options.activeSessionId, "/stop") };
    case "kill":
      return { type: "kill", id: resolveId(tokens[0], options.activeSessionId, "/kill") };
    case "delete":
      return { type: "delete", id: resolveId(tokens[0], options.activeSessionId, "/delete") };
    case "list":
      return { type: "list", runningOnly: tokens.includes("--running") };
    case "resources": {
      const parsedPort = tokens[0] ? Number(tokens[0]) : undefined;
      return { type: "resources", port: Number.isFinite(parsedPort) ? parsedPort : undefined };
    }
    case "logs":
      return { type: "logs", id: resolveId(tokens[0], options.activeSessionId, "/logs") };
    case "summary":
      return { type: "summary", id: resolveId(tokens[0], options.activeSessionId, "/summary") };
    case "wait": {
      const id = options.activeSessionId ?? (tokens.length > 1 ? tokens.shift() : undefined);
      const pattern = tokens.join(" ").trim();
      if (!id || !pattern) {
        throw new Error("/wait requires a session id and pattern");
      }
      return { type: "wait", id, pattern };
    }
    case "input": {
      const id = options.activeSessionId ?? (tokens.length > 1 ? tokens.shift() : undefined);
      const text = tokens.join(" ").trim();
      if (!id || !text) {
        throw new Error("/input requires a session id and text");
      }
      return { type: "input", id, text };
    }
    case "snapshot":
      return { type: "snapshot" };
    case "prune":
      return { type: "prune", confirm: tokens.includes("--confirm") || tokens.includes("confirm") };
    case "lease":
      return { type: "lease", id: resolveId(tokens[0], options.activeSessionId, "/lease") };
    case "observe":
      return { type: "observe", id: resolveId(tokens[0], options.activeSessionId, "/observe") };
    case "memory": {
      const action = tokens[0]?.toLowerCase();
      if (action === "init") {
        return { type: "memory", action: "init" };
      }
      if (action === "apply") {
        return { type: "memory", action: "apply", id: resolveId(tokens[1], options.activeSessionId, "/memory apply") };
      }
      return { type: "memory", action: "show", id: resolveId(tokens[0], options.activeSessionId, "/memory") };
    }
    case "init":
      return { type: "init" };
    case "daemon": {
      const action = tokens[0]?.toLowerCase();
      if (action === "start" || action === "stop" || action === "status") {
        return { type: "daemon", action };
      }
      throw new Error("/daemon requires start, stop, or status");
    }
    case "test":
      return { type: "test" };
    case "clear":
      return { type: "clear" };
    case "clear-context":
      return { type: "clear-context" };
    case "context":
      return { type: "context", id: tokens[0] };
    case "exit":
    case "quit":
      return { type: "exit" };
    default:
      throw new Error(`Unknown command: /${commandName}`);
  }
}
