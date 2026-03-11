import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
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
  ChainedSessionSpec,
  ContractCheckResult,
  ConventionUpdateRecord,
  FailureReason,
  OutputLine,
  Session as SessionRecord,
  SessionChainState,
  SessionContract,
  SessionEvent,
  SessionLease,
  WaitForResult,
} from "../shared/types.js";
import { RingBuffer } from "./buffer.js";
import { EventLog } from "./event-log.js";

const ANSI_PATTERN = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[a-zA-Z\d]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;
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
  contract?: SessionContract;
  chain?: SessionChainState;
  spawnedBySessionId?: string;
  noOutputTimeoutMs: number;
  stallThresholdMs?: number;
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
  contractRuntimeOptions?: SessionContractRuntimeOptions;
}

export interface SessionContractRuntimeOptions {
  httpRequest?: (url: string) => Promise<{ ok: boolean; status: number }>;
  commandRunner?: (command: string, options: { cwd?: string; env?: Record<string, string>; shell?: string }) => Promise<number>;
  httpRetryDelayMs?: number;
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

function cloneChainedSessionSpec(spec: ChainedSessionSpec | undefined): ChainedSessionSpec | undefined {
  if (!spec) {
    return undefined;
  }

  return {
    ...spec,
    env: spec.env ? { ...spec.env } : undefined,
    tags: spec.tags ? { ...spec.tags } : undefined,
    metadata: spec.metadata ? { ...spec.metadata } : undefined,
    contract: spec.contract ? { ...spec.contract } : undefined,
    stallThresholdMs: spec.stallThresholdMs,
  };
}

function cloneSessionChainState(chain: SessionChainState | undefined): SessionChainState | undefined {
  if (!chain) {
    return undefined;
  }

  return {
    ...chain,
    onSuccess: cloneChainedSessionSpec(chain.onSuccess),
  };
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

function cloneContract(contract: SessionContract | undefined): SessionContract | undefined {
  if (!contract) {
    return undefined;
  }

  return {
    ...contract,
    file_exists: contract.file_exists ? [...contract.file_exists] : undefined,
  };
}

function cloneContractResults(results: ContractCheckResult[] | undefined): ContractCheckResult[] | undefined {
  return results ? results.map((result) => ({ ...result })) : undefined;
}

function cloneLease(lease: SessionLease | undefined): SessionLease | undefined {
  return lease ? { ...lease } : undefined;
}

function cloneLeases(leases: SessionLease[] | undefined): SessionLease[] | undefined {
  return leases ? leases.map((lease) => ({ ...lease })) : undefined;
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveContractPath(filePath: string, cwd: string | undefined): string {
  if (path.isAbsolute(filePath)) {
    return filePath;
  }

  return path.resolve(cwd ?? process.cwd(), filePath);
}

async function defaultHttpRequest(url: string): Promise<{ ok: boolean; status: number }> {
  const response = await fetch(url);
  return {
    ok: response.status === 200,
    status: response.status,
  };
}

async function defaultCommandRunner(
  command: string,
  options: { cwd?: string; env?: Record<string, string>; shell?: string },
): Promise<number> {
  const configuredShell = resolveShellExecutable(options.shell);
  const shell =
    process.platform === "win32"
      ? configuredShell ?? "powershell.exe"
      : configuredShell ?? resolveShellExecutable(process.env.SHELL) ?? "/bin/bash";

  const args =
    process.platform === "win32"
      ? isPowerShellExecutable(shell)
        ? ["-NoProfile", "-Command", command]
        : ["/d", "/s", "/c", command]
      : ["-lc", command];

  return await new Promise<number>((resolve, reject) => {
    const child = spawn(shell, args, {
      cwd: options.cwd,
      env: {
        ...process.env,
        ...(options.env ?? {}),
      },
      stdio: "ignore",
      windowsHide: true,
    });

    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
  });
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
  private readonly spawnOptions: {
    command: string;
    cwd?: string;
    env?: Record<string, string>;
    shell?: string;
  };
  private onSnapshotChange?: (snapshot: SessionRecord) => void | Promise<void>;
  private readonly httpRequest: (url: string) => Promise<{ ok: boolean; status: number }>;
  private readonly commandRunner: (command: string, options: { cwd?: string; env?: Record<string, string>; shell?: string }) => Promise<number>;
  private readonly httpRetryDelayMs: number;

  private pty?: PtyLike;
  private disposables: Disposable[] = [];
  private sequence = 0;
  private pendingLine = "";
  private inactivityTimer?: NodeJS.Timeout;
  private pendingFailureReason?: FailureReason;
  private inputCallTimestamps: number[] = [];
  private sideEffectsDisabled = false;

  public constructor(options: SessionRuntimeOptions) {
    super();

    const effectiveSpawnCwd = options.initialSession?.cwd ?? options.cwd ?? process.cwd();

    this.eventLog = options.eventLog;
    this.outputBuffer = new RingBuffer<OutputLine>(options.outputBufferSize ?? BUFFER_SIZE);
    this.ptyFactory = options.ptyFactory ?? defaultPtyFactory;
    this.now = options.now ?? Date.now;
    this.spawnOptions = {
      command: options.command,
      cwd: effectiveSpawnCwd,
      env: options.env,
      shell: options.shell,
    };
    this.onSnapshotChange = options.onSnapshotChange;
    this.httpRequest = options.contractRuntimeOptions?.httpRequest ?? defaultHttpRequest;
    this.commandRunner = options.contractRuntimeOptions?.commandRunner ?? defaultCommandRunner;
    this.httpRetryDelayMs = options.contractRuntimeOptions?.httpRetryDelayMs ?? 500;
    const hydratedLines = options.initialOutputLines ?? [];
    this.state = options.initialSession
      ? {
          ...options.initialSession,
          cwd: options.initialSession.cwd ?? effectiveSpawnCwd,
          tags: { ...options.initialSession.tags },
          metadata: { ...options.initialSession.metadata },
          contract: cloneContract(options.initialSession.contract),
          contractResults: cloneContractResults(options.initialSession.contractResults),
          lease: cloneLease(options.initialSession.lease),
          chain: cloneSessionChainState(options.initialSession.chain),
          observers: cloneLeases(options.initialSession.observers),
        }
      : {
          id: options.id,
          command: options.command,
          cwd: effectiveSpawnCwd,
          status: "running",
          startedAt: new Date(this.now()).toISOString(),
          tags: { ...(options.tags ?? {}) },
          metadata: { ...(options.metadata ?? {}) },
          backendType: "local-pty",
          failureReason: "none",
          noOutputTimeoutMs: options.noOutputTimeoutMs,
          stallThresholdMs: options.stallThresholdMs ?? 60_000,
          correlationId: options.correlationId,
          contract: cloneContract(options.contract),
          contractStatus: options.contract ? "pending" : null,
          contractResults: options.contract ? [] : undefined,
          lease: undefined,
          observers: [],
          chain: cloneSessionChainState(options.chain),
          spawnedBySessionId: options.spawnedBySessionId,
        };

    for (const line of hydratedLines) {
      this.outputBuffer.push(line);
    }

    const maxHydratedSequence = hydratedLines.length > 0 ? hydratedLines[hydratedLines.length - 1]?.sequence ?? 0 : 0;
    this.sequence = Math.max(options.initialSequence ?? 0, maxHydratedSequence);

    if (options.autoStart ?? true) {
      this.startProcess();
    }
  }

  public startProcess(): void {
    if (this.pty || this.state.status !== "running") {
      return;
    }

    this.start();
  }

  public getSnapshot(): SessionRecord {
    this.pruneExpiredLeases();
    return {
      ...this.state,
      tags: { ...this.state.tags },
      metadata: { ...this.state.metadata },
      contract: cloneContract(this.state.contract),
      contractResults: cloneContractResults(this.state.contractResults),
      lease: cloneLease(this.state.lease),
      chain: cloneSessionChainState(this.state.chain),
      observers: cloneLeases(this.state.observers),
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
    this.sideEffectsDisabled = true;
  }

  public markChainStarted(childSessionId: string): void {
    if (!this.state.chain) {
      return;
    }

    this.state.chain = {
      ...this.state.chain,
      status: "started",
      childSessionId,
      triggeredAt: new Date(this.now()).toISOString(),
      error: undefined,
    };
    this.persistSnapshot();
  }

  public markChainFailed(error: string): void {
    if (!this.state.chain) {
      return;
    }

    this.state.chain = {
      ...this.state.chain,
      status: "failed",
      triggeredAt: new Date(this.now()).toISOString(),
      error,
    };
    this.persistSnapshot();
  }

  public markChainSkipped(reason: string): void {
    if (!this.state.chain) {
      return;
    }

    this.state.chain = {
      ...this.state.chain,
      status: "skipped",
      triggeredAt: new Date(this.now()).toISOString(),
      reason,
      error: undefined,
    };
    this.persistSnapshot();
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

  public acquireLease(clientId: string, role: "driver" | "observer", ttlMs = 5 * 60 * 1000): { granted: boolean; lease?: SessionLease } {
    this.pruneExpiredLeases();
    const nextLease: SessionLease = {
      owner: clientId,
      role,
      acquiredAt: this.now(),
      expiresAt: this.now() + ttlMs,
    };

    if (role === "driver") {
      if (this.state.lease && this.state.lease.owner !== clientId) {
        return {
          granted: false,
          lease: { ...this.state.lease },
        };
      }

      this.state.lease = nextLease;
      this.persistSnapshot();
      return { granted: true, lease: nextLease };
    }

    const observers = this.state.observers ?? [];
    const existingObserverIndex = observers.findIndex((observer) => observer.owner === clientId);
    if (existingObserverIndex >= 0) {
      observers[existingObserverIndex] = nextLease;
    } else {
      observers.push(nextLease);
    }
    this.state.observers = observers;
    this.persistSnapshot();
    return { granted: true, lease: nextLease };
  }

  public releaseLease(clientId: string): { released: boolean } {
    this.pruneExpiredLeases();
    let released = false;
    if (this.state.lease?.owner === clientId) {
      this.state.lease = undefined;
      released = true;
    }

    const observers = this.state.observers ?? [];
    const filtered = observers.filter((observer) => observer.owner !== clientId);
    if (filtered.length !== observers.length) {
      this.state.observers = filtered;
      released = true;
    }

    if (released) {
      this.persistSnapshot();
    }

    return { released };
  }

  public assertDriver(clientId?: string): void {
    this.pruneExpiredLeases();
    if (!this.state.lease) {
      return;
    }

    if (!clientId || this.state.lease.owner !== clientId) {
      throw new DeepLatchError("ERR_POLICY_DENIED", `session ${this.state.id} is leased by ${this.state.lease.owner}`, {
        owner: this.state.lease.owner,
        role: this.state.lease.role,
        expiresAt: this.state.lease.expiresAt,
      });
    }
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

  public async stopAndWaitForExit(signal = DEFAULT_SIGNAL, reason: FailureReason = "killed_by_user", timeoutMs = 5_000): Promise<void> {
    if (!this.pty || this.state.status !== "running") {
      return;
    }

    let timer: NodeJS.Timeout | undefined;
    const onExit = (event: SessionEvent, resolve: () => void): void => {
      if (event.type !== "exit") {
        return;
      }
      resolve();
    };
    const cleanup = (listener: (event: SessionEvent) => void): void => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      this.off("event", listener);
    };

    let listener: ((event: SessionEvent) => void) | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        listener = (event: SessionEvent) => onExit(event, resolve);
        this.on("event", listener);
        timer = setTimeout(() => {
          cleanup(listener!);
          reject(new Error(`Timed out waiting for session ${this.state.id} to exit after stop`));
        }, timeoutMs);

        try {
          this.stop(signal, reason);
        } catch (error) {
          cleanup(listener);
          reject(error);
        }
      });
    } finally {
      if (listener) {
        cleanup(listener);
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

  private start(): void {
    this.pty = this.ptyFactory({
      command: this.spawnOptions.command,
      cwd: this.spawnOptions.cwd,
      env: this.spawnOptions.env,
      shell: this.spawnOptions.shell,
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
      if (line.length === 0 && rawLine.includes("\u001b")) {
        continue;
      }

      this.emitOutputLine(line, "stdout");
    }
  }

  public async verifyContractIfNeeded(): Promise<void> {
    if (!this.state.contract || this.state.contractStatus !== "pending" || this.state.status === "running") {
      return;
    }

    await this.verifyContract(this.state.exitCode ?? 0);
  }

  private handleExit(exitCode: number, signal?: number): void {
    if (this.pendingLine.length > 0) {
      const finalLine = stripAnsi(this.pendingLine);
      if (!(finalLine.length === 0 && this.pendingLine.includes("\u001b"))) {
        this.emitOutputLine(finalLine, "stdout");
      }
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

    if (this.state.contract && this.state.contractStatus === "pending") {
      void this.verifyContract(exitCode);
    }

    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables = [];
    this.pty = undefined;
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

  public recordStatusEvent(data: string, reason?: FailureReason): SessionEvent {
    return this.emitEvent("status", data, reason);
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

    if (this.sideEffectsDisabled) {
      return event;
    }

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

  private pruneExpiredLeases(): void {
    const now = this.now();
    let changed = false;

    if (this.state.lease && this.state.lease.expiresAt <= now) {
      this.state.lease = undefined;
      changed = true;
    }

    const observers = this.state.observers ?? [];
    const filteredObservers = observers.filter((observer) => observer.expiresAt > now);
    if (filteredObservers.length !== observers.length) {
      this.state.observers = filteredObservers;
      changed = true;
    }

    if (changed) {
      this.persistSnapshot();
    }
  }

  private async verifyContract(exitCode: number): Promise<void> {
    const contract = this.state.contract;
    if (!contract) {
      return;
    }

    const results: ContractCheckResult[] = [];
    const expectedExitCode = contract.exit_code ?? 0;
    results.push({
      check: "exit_code",
      ok: exitCode === expectedExitCode,
      expected: expectedExitCode,
      actual: exitCode,
    });

    for (const filePath of contract.file_exists ?? []) {
      const resolvedFilePath = resolveContractPath(filePath, this.spawnOptions.cwd);
      const exists = existsSync(resolvedFilePath);
      results.push({
        check: "file_exists",
        ok: exists,
        expected: true,
        actual: exists,
        details: filePath,
      });
    }

    if (contract.pattern_matched) {
      try {
        const regex = new RegExp(contract.pattern_matched);
        const outputLines = await this.eventLog.readOutputLines();
        const match = outputLines.find((line) => regexMatches(regex, line.line));
        results.push({
          check: "pattern_matched",
          ok: Boolean(match),
          expected: contract.pattern_matched,
          actual: match?.line ?? null,
          sequence: match?.sequence,
        });
      } catch (error) {
        results.push({
          check: "pattern_matched",
          ok: false,
          expected: contract.pattern_matched,
          actual: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (contract.http_healthy) {
      let lastStatus = 0;
      let healthy = false;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
          const response = await this.httpRequest(contract.http_healthy);
          lastStatus = response.status;
          if (response.ok) {
            healthy = true;
            break;
          }
        } catch {
          lastStatus = 0;
        }

        if (attempt < 9) {
          await delay(this.httpRetryDelayMs);
        }
      }

      results.push({
        check: "http_healthy",
        ok: healthy,
        expected: 200,
        actual: lastStatus,
        details: contract.http_healthy,
      });
    }

    if (contract.command) {
      const commandExitCode = await this.commandRunner(contract.command, this.spawnOptions);
      results.push({
        check: "command",
        ok: commandExitCode === 0,
        expected: 0,
        actual: commandExitCode,
        details: contract.command,
      });
    }

    this.state.contractResults = results;
    const verified = results.every((result) => result.ok);
    this.state.contractStatus = verified ? "verified" : "failed";
    if (verified) {
      if (this.state.failureReason === "exit_code_nonzero" || this.state.failureReason === "none") {
        this.state.failureReason = "none";
      }
      this.persistSnapshot();
      this.emitEvent("status", "Contract verified");
      return;
    }

    this.state.failureReason = "contract_violation";
    this.persistSnapshot();
    this.emitEvent(
      "status",
      `Contract failed: ${results.filter((result) => !result.ok).map((result) => result.check).join(", ")}`,
      "contract_violation",
    );
  }
}

