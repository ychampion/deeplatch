import { EventEmitter } from "node:events";
import { spawn as ptySpawn, type IPty } from "node-pty";
import {
  BUFFER_SIZE,
  DEFAULT_SIGNAL,
  DEFAULT_WAIT_FOR_TIMEOUT_MS,
  MAX_SEND_INPUT_BYTES,
  MAX_SEND_INPUT_CALLS_PER_SEC,
  MAX_WAIT_FOR_TIMEOUT_MS,
} from "../shared/constants.js";
import { DeepLatchError } from "../shared/errors.js";
import type {
  FailureReason,
  OutputLine,
  Session as SessionRecord,
  SessionEvent,
  WaitForResult,
} from "../shared/types.js";
import { RingBuffer } from "./buffer.js";
import { EventLog } from "./event-log.js";

const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;
const SIGNAL_NUMBER_TO_NAME: Record<number, string> = {
  1: "SIGHUP",
  2: "SIGINT",
  3: "SIGQUIT",
  4: "SIGILL",
  5: "SIGTRAP",
  6: "SIGABRT",
  7: "SIGBUS",
  8: "SIGFPE",
  9: "SIGKILL",
  10: "SIGUSR1",
  11: "SIGSEGV",
  12: "SIGUSR2",
  13: "SIGPIPE",
  14: "SIGALRM",
  15: "SIGTERM",
  17: "SIGCHLD",
  18: "SIGCONT",
  19: "SIGSTOP",
  20: "SIGTSTP",
  21: "SIGTTIN",
  22: "SIGTTOU",
  23: "SIGURG",
  24: "SIGXCPU",
  25: "SIGXFSZ",
  26: "SIGVTALRM",
  27: "SIGPROF",
  28: "SIGWINCH",
  29: "SIGIO",
  30: "SIGPWR",
  31: "SIGSYS",
};

export type Disposable = { dispose(): void };

export type PtyLike = {
  pid: number;
  write(data: string): void;
  kill(signal?: string): void;
  onData(callback: (data: string) => void): Disposable;
  onExit(callback: (event: { exitCode: number; signal?: number }) => void): Disposable;
};

export interface SessionRuntimeOptions {
  id: string;
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  shell?: string;
  tags?: Record<string, string>;
  metadata?: Record<string, unknown>;
  correlationId?: string;
  noOutputTimeoutMs: number;
  outputBufferSize?: number;
  eventLog: EventLog;
  ptyFactory?: (options: {
    command: string;
    cwd?: string;
    env?: Record<string, string>;
    shell?: string;
  }) => PtyLike;
  now?: () => number;
  autoStart?: boolean;
  initialSession?: SessionRecord;
  initialOutputLines?: OutputLine[];
  initialSequence?: number;
  onSnapshotChange?: (snapshot: SessionRecord) => void | Promise<void>;
}

function defaultPtyFactory(options: {
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  shell?: string;
}): PtyLike {
  const configuredShell = resolveShellExecutable(options.shell);

  const shell =
    process.platform === "win32"
      ? configuredShell ?? "powershell.exe"
      : configuredShell ?? resolveShellExecutable(process.env.SHELL) ?? "/bin/bash";

  const args =
    process.platform === "win32"
      ? isPowerShellExecutable(shell)
        ? ["-NoProfile", "-Command", options.command]
        : ["/d", "/s", "/c", options.command]
      : ["-lc", options.command];

  const spawnOptions = {
    name: "xterm-256color",
    cwd: options.cwd ?? process.cwd(),
    env: {
      ...process.env,
      ...(options.env ?? {}),
    },
    cols: 120,
    rows: 30,
  } satisfies Parameters<typeof ptySpawn>[2];

  try {
    return ptySpawn(shell, args, spawnOptions);
  } catch (error) {
    if (process.platform !== "win32" && shell !== "/bin/sh") {
      try {
        return ptySpawn("/bin/sh", ["-lc", options.command], spawnOptions);
      } catch (fallbackError) {
        const primaryMessage = error instanceof Error ? error.message : String(error);
        const fallbackMessage = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
        throw new Error(
          `PTY spawn failed: shell=${shell}, fallback=/bin/sh, cwd=${spawnOptions.cwd}, primary=${primaryMessage}, fallback=${fallbackMessage}`,
        );
      }
    }

    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`PTY spawn failed: shell=${shell}, cwd=${spawnOptions.cwd}, error=${message}`);
  }
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

function resolveShellExecutable(shell: string | undefined): string | undefined {
  if (!shell) {
    return undefined;
  }

  const trimmed = shell.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  const quotedMatch = trimmed.match(/^"([^"]+)"(?:\s|$)|^'([^']+)'(?:\s|$)/);
  if (quotedMatch) {
    return quotedMatch[1] ?? quotedMatch[2];
  }

  const firstToken = trimmed.split(/\s+/, 1)[0];
  return firstToken?.length ? firstToken : undefined;
}

function isPowerShellExecutable(executable: string): boolean {
  const normalized = executable.toLowerCase();
  return normalized.includes("powershell") || normalized.includes("pwsh");
}

function regexMatches(regex: RegExp, input: string): boolean {
  regex.lastIndex = 0;
  return regex.test(input);
}

function signalNumberToName(signal?: number): string | undefined {
  if (signal === undefined || signal <= 0) {
    return undefined;
  }

  return SIGNAL_NUMBER_TO_NAME[signal] ?? `SIG${signal}`;
}

export class SessionRuntime extends EventEmitter {
  private readonly state: SessionRecord;
  private readonly outputBuffer: RingBuffer<OutputLine>;
  private readonly eventLog: EventLog;
  private readonly ptyFactory: (options: {
    command: string;
    cwd?: string;
    env?: Record<string, string>;
    shell?: string;
  }) => PtyLike;
  private readonly now: () => number;
  private onSnapshotChange?: (snapshot: SessionRecord) => void | Promise<void>;

  private pty?: PtyLike;
  private disposables: Disposable[] = [];
  private sequence = 0;
  private pendingLine = "";
  private inactivityTimer?: NodeJS.Timeout;
  private pendingFailureReason?: FailureReason;
  private inputCallTimestamps: number[] = [];

  public constructor(options: SessionRuntimeOptions) {
    super();

    this.eventLog = options.eventLog;
    this.outputBuffer = new RingBuffer<OutputLine>(options.outputBufferSize ?? BUFFER_SIZE);
    this.ptyFactory = options.ptyFactory ?? defaultPtyFactory;
    this.now = options.now ?? Date.now;
    this.onSnapshotChange = options.onSnapshotChange;
    const hydratedLines = options.initialOutputLines ?? [];
    this.state = options.initialSession
      ? {
          ...options.initialSession,
          tags: { ...options.initialSession.tags },
          metadata: { ...options.initialSession.metadata },
        }
      : {
          id: options.id,
          command: options.command,
          status: "running",
          startedAt: new Date(this.now()).toISOString(),
          tags: { ...(options.tags ?? {}) },
          metadata: { ...(options.metadata ?? {}) },
          backendType: "local-pty",
          failureReason: "none",
          noOutputTimeoutMs: options.noOutputTimeoutMs,
          correlationId: options.correlationId,
        };

    for (const line of hydratedLines) {
      this.outputBuffer.push(line);
    }

    const maxHydratedSequence = hydratedLines.length > 0 ? hydratedLines[hydratedLines.length - 1]?.sequence ?? 0 : 0;
    this.sequence = Math.max(options.initialSequence ?? 0, maxHydratedSequence);

    if (options.autoStart ?? true) {
      this.start(options);
    }
  }

  public getSnapshot(): SessionRecord {
    return {
      ...this.state,
      tags: { ...this.state.tags },
      metadata: { ...this.state.metadata },
    };
  }

  public getOutput(sinceSequence?: number, count?: number): OutputLine[] {
    let lines = this.outputBuffer.toArray();

    if (sinceSequence !== undefined) {
      lines = lines.filter((line) => line.sequence > sinceSequence);
    }

    if (count !== undefined && count > 0 && lines.length > count) {
      lines = lines.slice(-count);
    }

    return lines;
  }

  public update(patch: { tags?: Record<string, string>; metadata?: Record<string, unknown> }): void {
    if (patch.tags) {
      this.state.tags = { ...this.state.tags, ...patch.tags };
    }

    if (patch.metadata) {
      this.state.metadata = { ...this.state.metadata, ...patch.metadata };
    }

    this.persistSnapshot();
  }

  public onEvent(listener: (event: SessionEvent) => void): () => void {
    this.on("event", listener);
    return () => this.off("event", listener);
  }

  public disableSnapshotPersistence(): void {
    this.onSnapshotChange = undefined;
  }

  public sendInput(input: string): void {
    if (!this.pty || this.state.status !== "running") {
      throw new DeepLatchError("ERR_INVALID_PARAMS", `session ${this.state.id} is not running`);
    }

    const byteSize = Buffer.byteLength(input, "utf8");
    if (byteSize > MAX_SEND_INPUT_BYTES) {
      throw new DeepLatchError("ERR_POLICY_DENIED", `send_input exceeds ${MAX_SEND_INPUT_BYTES} bytes`, {
        maxBytes: MAX_SEND_INPUT_BYTES,
        actualBytes: byteSize,
      });
    }

    const now = this.now();
    this.inputCallTimestamps = this.inputCallTimestamps.filter((timestamp) => now - timestamp < 1_000);

    if (this.inputCallTimestamps.length >= MAX_SEND_INPUT_CALLS_PER_SEC) {
      throw new DeepLatchError(
        "ERR_POLICY_DENIED",
        `send_input rate exceeded: max ${MAX_SEND_INPUT_CALLS_PER_SEC} calls/sec`,
        { maxCallsPerSecond: MAX_SEND_INPUT_CALLS_PER_SEC },
      );
    }

    this.inputCallTimestamps.push(now);
    this.pty.write(input);
  }

  public stop(signal = DEFAULT_SIGNAL, reason: FailureReason = "killed_by_user"): void {
    if (!this.pty || this.state.status !== "running") {
      return;
    }

    this.pendingFailureReason = reason;
    this.state.failureReason = reason;
    this.persistSnapshot();

    try {
      this.pty.kill(signal);
    } catch {
      try {
        this.pty.kill();
      } catch {
        // Best effort: if PTY kill fails, session may still exit externally.
      }
    }
  }

  public async waitFor(pattern: string, timeoutMs = DEFAULT_WAIT_FOR_TIMEOUT_MS, flags?: string): Promise<WaitForResult> {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new DeepLatchError("ERR_INVALID_PARAMS", "timeoutMs must be greater than 0");
    }

    if (timeoutMs > MAX_WAIT_FOR_TIMEOUT_MS) {
      throw new DeepLatchError("ERR_INVALID_PARAMS", `timeoutMs cannot exceed ${MAX_WAIT_FOR_TIMEOUT_MS}`, {
        maxTimeoutMs: MAX_WAIT_FOR_TIMEOUT_MS,
      });
    }

    const regex = new RegExp(pattern, flags);
    const start = this.now();

    const fromBuffer = this.findMatch(regex, this.outputBuffer.toArray());
    if (fromBuffer) {
      return {
        matched: true,
        line: fromBuffer.line,
        sequence: fromBuffer.sequence,
        elapsedMs: this.now() - start,
      };
    }

    const fromLog = this.findMatch(regex, await this.eventLog.readOutputLines());
    if (fromLog) {
      return {
        matched: true,
        line: fromLog.line,
        sequence: fromLog.sequence,
        elapsedMs: this.now() - start,
      };
    }

    return await new Promise<WaitForResult>((resolve) => {
      const timer = setTimeout(() => {
        cleanup();
        resolve({ matched: false, elapsedMs: this.now() - start });
      }, timeoutMs);

      const onSessionEvent = (event: SessionEvent): void => {
        if (event.type !== "stdout" && event.type !== "stderr") {
          return;
        }

        if (!regexMatches(regex, event.data)) {
          return;
        }

        cleanup();
        resolve({
          matched: true,
          line: event.data,
          sequence: event.sequence,
          elapsedMs: this.now() - start,
        });
      };

      const cleanup = (): void => {
        clearTimeout(timer);
        this.off("event", onSessionEvent);
      };

      this.on("event", onSessionEvent);
    });
  }

  public markLost(): void {
    if (this.state.status !== "running") {
      return;
    }

    this.state.status = "lost";
    this.state.failureReason = "daemon_restart_lost";
    this.state.endedAt = new Date(this.now()).toISOString();
    this.persistSnapshot();
    this.emitEvent("status", "Session marked lost after daemon restart", "daemon_restart_lost");
  }

  private start(options: SessionRuntimeOptions): void {
    this.pty = this.ptyFactory({
      command: options.command,
      cwd: options.cwd,
      env: options.env,
      shell: options.shell,
    });

    this.state.pid = this.pty.pid;

    this.disposables.push(this.pty.onData((data) => this.handleRawOutput(data)));
    this.disposables.push(this.pty.onExit((exit) => this.handleExit(exit.exitCode, exit.signal)));

    this.emitEvent("status", "Session started");
    this.resetInactivityTimer();
    this.persistSnapshot();
  }

  private handleRawOutput(chunk: string): void {
    this.resetInactivityTimer();

    const normalizedChunk = chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    this.pendingLine += normalizedChunk;

    const lines = this.pendingLine.split("\n");
    this.pendingLine = lines.pop() ?? "";

    for (const rawLine of lines) {
      const line = stripAnsi(rawLine);
      this.emitOutputLine(line, "stdout");
    }
  }

  private handleExit(exitCode: number, signal?: number): void {
    if (this.pendingLine.length > 0) {
      this.emitOutputLine(stripAnsi(this.pendingLine), "stdout");
      this.pendingLine = "";
    }

    this.clearInactivityTimer();

    this.state.status = "exited";
    this.state.exitCode = exitCode;
    this.state.signal = signalNumberToName(signal);
    this.state.endedAt = new Date(this.now()).toISOString();

    if (this.pendingFailureReason) {
      this.state.failureReason = this.pendingFailureReason;
    } else if (signalNumberToName(signal)) {
      this.state.failureReason = "signal_terminated";
    } else if (exitCode !== 0) {
      this.state.failureReason = "exit_code_nonzero";
    } else {
      this.state.failureReason = "none";
    }

    this.persistSnapshot();
    this.emitEvent("exit", `Process exited with code ${exitCode}`, this.state.failureReason);

    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables = [];
  }

  private emitOutputLine(line: string, type: "stdout" | "stderr"): void {
    const event = this.emitEvent(type, line);

    this.outputBuffer.push({
      sequence: event.sequence,
      timestamp: event.timestamp,
      type,
      line,
    });
  }

  private emitEvent(type: SessionEvent["type"], data: string, reason?: FailureReason): SessionEvent {
    this.sequence += 1;

    const event: SessionEvent = {
      type,
      sessionId: this.state.id,
      timestamp: new Date(this.now()).toISOString(),
      data,
      sequence: this.sequence,
      correlationId: this.state.correlationId,
      reason,
    };

    void this.eventLog.append(event).catch(() => {
      // Event persistence errors should not break active sessions.
    });

    this.emit("event", event);
    return event;
  }

  private resetInactivityTimer(): void {
    if (this.state.noOutputTimeoutMs === 0 || this.state.status !== "running") {
      return;
    }

    this.clearInactivityTimer();

    this.inactivityTimer = setTimeout(() => {
      this.handleNoOutputTimeout();
    }, this.state.noOutputTimeoutMs);
  }

  private clearInactivityTimer(): void {
    if (!this.inactivityTimer) {
      return;
    }

    clearTimeout(this.inactivityTimer);
    this.inactivityTimer = undefined;
  }

  private handleNoOutputTimeout(): void {
    if (this.state.status !== "running") {
      return;
    }

    this.pendingFailureReason = "no_output_timeout";
    this.state.failureReason = "no_output_timeout";
    this.persistSnapshot();
    this.emitEvent(
      "status",
      `No stdout/stderr received for ${this.state.noOutputTimeoutMs}ms; terminating session`,
      "no_output_timeout",
    );

    this.stop(DEFAULT_SIGNAL, "no_output_timeout");
  }

  private findMatch(regex: RegExp, lines: OutputLine[]): OutputLine | undefined {
    for (const line of lines) {
      if (regexMatches(regex, line.line)) {
        return line;
      }
    }

    return undefined;
  }

  private persistSnapshot(): void {
    if (!this.onSnapshotChange) {
      return;
    }

    try {
      const maybePromise = this.onSnapshotChange(this.getSnapshot());
      if (maybePromise) {
        void Promise.resolve(maybePromise).catch(() => {
          // Snapshot persistence failures should not break active sessions.
        });
      }
    } catch {
      // Snapshot persistence failures should not break active sessions.
    }
  }
}
