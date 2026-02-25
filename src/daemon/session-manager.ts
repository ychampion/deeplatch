import { EventEmitter } from "node:events";
import os from "node:os";
import {
  BUFFER_SIZE,
  DEFAULT_NO_OUTPUT_TIMEOUT_MS,
  DEFAULT_WAIT_FOR_TIMEOUT_MS,
  MAX_CONCURRENT_SESSIONS,
  MAX_SEND_INPUT_BYTES,
  MAX_SEND_INPUT_CALLS_PER_SEC,
  MAX_WAIT_FOR_TIMEOUT_MS,
  MIN_NO_OUTPUT_TIMEOUT_MS,
} from "../shared/constants.js";
import { DeepLatchError } from "../shared/errors.js";
import { getDataDir } from "../shared/ipc-transport.js";
import { normalizeNoOutputTimeoutMs } from "../shared/security.js";
import type {
  Capabilities,
  GetOutputParams,
  OutputLine,
  Session,
  SessionListParams,
  SessionEvent,
  SessionUpdatePatch,
  StartSessionParams,
  Snapshot,
  WaitForParams,
  WaitForResult,
} from "../shared/types.js";
import { EventLog } from "./event-log.js";
import { type PtyLike, type SessionRuntimeOptions, SessionRuntime } from "./session.js";

export interface SessionManagerOptions {
  maxConcurrentSessions?: number;
  dataDir?: string;
  outputBufferSize?: number;
  ptyFactory?: SessionRuntimeOptions["ptyFactory"];
  now?: () => number;
}

export class SessionManager extends EventEmitter {
  private readonly sessions = new Map<string, SessionRuntime>();
  private readonly disposers = new Map<string, () => void>();
  private readonly maxConcurrentSessions: number;
  private readonly dataDir: string;
  private readonly outputBufferSize: number;
  private readonly ptyFactory?: SessionRuntimeOptions["ptyFactory"];
  private readonly now?: () => number;

  public constructor(options: SessionManagerOptions = {}) {
    super();
    this.maxConcurrentSessions = options.maxConcurrentSessions ?? MAX_CONCURRENT_SESSIONS;
    this.dataDir = options.dataDir ?? getDataDir();
    this.outputBufferSize = options.outputBufferSize ?? BUFFER_SIZE;
    this.ptyFactory = options.ptyFactory;
    this.now = options.now;
  }

  public async startSession(params: StartSessionParams): Promise<Session> {
    if (!params.id || params.id.trim().length === 0) {
      throw new DeepLatchError("ERR_INVALID_PARAMS", "session id is required");
    }

    if (!params.command || params.command.trim().length === 0) {
      throw new DeepLatchError("ERR_INVALID_PARAMS", "command is required");
    }

    if (this.sessions.has(params.id)) {
      throw new DeepLatchError("ERR_SESSION_EXISTS", `session ${params.id} already exists`);
    }

    const runningCount = [...this.sessions.values()].filter((session) => session.getSnapshot().status === "running").length;
    if (runningCount >= this.maxConcurrentSessions) {
      throw new DeepLatchError("ERR_MAX_SESSIONS", `max concurrent sessions (${this.maxConcurrentSessions}) reached`);
    }

    const noOutputTimeoutMs = normalizeNoOutputTimeoutMs(params.noOutputTimeoutMs ?? DEFAULT_NO_OUTPUT_TIMEOUT_MS);

    const session = new SessionRuntime({
      id: params.id,
      command: params.command,
      cwd: params.cwd,
      env: params.env,
      shell: params.shell,
      tags: params.tags,
      metadata: params.metadata,
      noOutputTimeoutMs,
      outputBufferSize: this.outputBufferSize,
      eventLog: new EventLog(params.id, this.dataDir),
      correlationId: params.correlationId,
      ptyFactory: this.ptyFactory,
      now: this.now,
    });

    this.sessions.set(params.id, session);
    this.disposers.set(
      params.id,
      session.onEvent((event) => {
        this.emit("event", event);
      }),
    );

    return session.getSnapshot();
  }

  public getSession(id: string): Session {
    const session = this.requireSession(id);
    return session.getSnapshot();
  }

  public listSessions(filter?: SessionListParams): Session[] {
    let sessions = [...this.sessions.values()].map((session) => session.getSnapshot());

    if (!filter) {
      return sessions;
    }

    if (filter.status) {
      sessions = sessions.filter((session) => session.status === filter.status);
    }

    if (filter.tag) {
      sessions = sessions.filter((session) => Object.hasOwn(session.tags, filter.tag as string));
    }

    return sessions;
  }

  public updateSession(id: string, patch: SessionUpdatePatch): Session {
    const session = this.requireSession(id);
    session.update(patch);
    return session.getSnapshot();
  }

  public async deleteSession(id: string): Promise<{ deleted: boolean }> {
    const session = this.requireSession(id);
    if (session.getSnapshot().status === "running") {
      session.stop();
    }

    const dispose = this.disposers.get(id);
    dispose?.();
    this.disposers.delete(id);
    this.sessions.delete(id);

    return { deleted: true };
  }

  public getOutput(params: GetOutputParams): OutputLine[] {
    const session = this.requireSession(params.id);
    return session.getOutput(params.sinceSequence, params.count);
  }

  public sendInput(id: string, input: string): { accepted: true } {
    const session = this.requireSession(id);
    session.sendInput(input);
    return { accepted: true };
  }

  public stopSession(id: string, signal?: string): { stopped: true } {
    const session = this.requireSession(id);
    session.stop(signal, "killed_by_user");
    return { stopped: true };
  }

  public async waitFor(params: WaitForParams): Promise<WaitForResult> {
    const session = this.requireSession(params.id);
    return await session.waitFor(params.pattern, params.timeoutMs ?? DEFAULT_WAIT_FOR_TIMEOUT_MS, params.flags);
  }

  public subscribe(sessionId: string, listener: (event: SessionEvent) => void): () => void {
    this.requireSession(sessionId);

    const wrapped = (event: SessionEvent): void => {
      if (event.sessionId === sessionId) {
        listener(event);
      }
    };

    this.on("event", wrapped);
    return () => this.off("event", wrapped);
  }

  public getSnapshot(): Snapshot {
    return {
      sessions: this.listSessions(),
      host: {
        platform: process.platform,
        arch: os.arch(),
        uptimeSec: os.uptime(),
        totalMemory: os.totalmem(),
        freeMemory: os.freemem(),
      },
    };
  }

  public getCapabilities(): Capabilities {
    return {
      backendTypes: ["local-pty"],
      limits: {
        maxConcurrentSessions: this.maxConcurrentSessions,
        bufferSize: this.outputBufferSize,
        maxSendInputBytes: MAX_SEND_INPUT_BYTES,
        maxSendInputCallsPerSec: MAX_SEND_INPUT_CALLS_PER_SEC,
      },
      timeouts: {
        noOutputTimeoutDefaultMs: DEFAULT_NO_OUTPUT_TIMEOUT_MS,
        noOutputTimeoutMinMs: MIN_NO_OUTPUT_TIMEOUT_MS,
        waitForDefaultMs: DEFAULT_WAIT_FOR_TIMEOUT_MS,
        waitForMaxMs: MAX_WAIT_FOR_TIMEOUT_MS,
      },
      features: {
        waitFor: true,
      },
    };
  }

  public markRunningSessionsLost(): void {
    for (const session of this.sessions.values()) {
      session.markLost();
    }
  }

  private requireSession(id: string): SessionRuntime {
    const session = this.sessions.get(id);
    if (!session) {
      throw new DeepLatchError("ERR_SESSION_NOT_FOUND", `session ${id} not found`);
    }

    return session;
  }
}

export type { PtyLike };
