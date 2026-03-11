import { EventEmitter } from "node:events";
import { readdirSync, statSync, watch, type FSWatcher } from "node:fs";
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
  SESSION_RETENTION_MS,
} from "../shared/constants.js";
import { discoverConventions } from "../shared/conventions.js";
import { DeepLatchError } from "../shared/errors.js";
import { getDataDir } from "../shared/ipc-transport.js";
import { logger } from "../shared/logger.js";
import { assertValidSessionId } from "../shared/session-id.js";
import { normalizeNoOutputTimeoutMs } from "../shared/security.js";
import {
  acknowledgeConventionUpdates,
  appendConventionUpdate,
  buildConventionMetadata,
  getPendingConventionUpdate,
  getSessionConventions,
  getSessionMemoryProposals,
  refreshConventionMetadata,
  setMemoryProposals,
} from "../shared/session-memory.js";
import type {
  Capabilities,
  ChainedSessionSpec,
  ConventionUpdateRecord,
  FailureReason,
  GetSessionContextParams,
  GetOutputParams,
  GetSessionSummaryParams,
  LeaseSessionParams,
  OutputLine,
  PruneSessionsParams,
  PruneSessionsResult,
  ReleaseSessionParams,
  Session,
  SessionChainState,
  SessionContext,
  SessionContextIncident,
  SessionConventions,
  SessionEvent,
  SessionListParams,
  SessionMemoryProposals,
  SessionSummary,
  SessionUpdatePatch,
  StartSessionParams,
  Snapshot,
  WaitForParams,
  WaitForResult,
} from "../shared/types.js";
import { AuditLog } from "./audit-log.js";
import { EventLog } from "./event-log.js";
import { generateMemoryProposals } from "./memory-proposals.js";
import { ResourceRegistry, type ResourceRegistryOptions } from "./resource-registry.js";
import { deleteSessionMetadata, getSessionDir, readAllSessionMetadata, writeSessionMetadata } from "./session-store.js";
import { type PtyLike, type SessionContractRuntimeOptions, type SessionRuntimeOptions, SessionRuntime } from "./session.js";

const AUTO_PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const DEFAULT_SESSION_SUMMARY_TAIL_LINES = 10;
const SESSION_SUMMARY_PRIMARY_ERROR_PATTERN = /(cannot find|not found|exception|traceback|panic|fatal|enoent|eaddrinuse|typeerror|referenceerror|syntaxerror|error)/i;
const SESSION_SUMMARY_FALLBACK_ERROR_PATTERN = /(failed)/i;
const CONTEXT_ERROR_LIKE_PATTERN = /(cannot find|not found|exception|traceback|panic|fatal|enoent|eaddrinuse|typeerror|referenceerror|syntaxerror|error|failed)/i;
const FIND_RESOURCE_RETRY_ATTEMPTS = 6;
const FIND_RESOURCE_RETRY_DELAY_MS = 250;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getDirectorySizeBytes(directoryPath: string): number {
  try {
    const stats = statSync(directoryPath);
    if (!stats.isDirectory()) {
      return stats.size;
    }

    return readdirSync(directoryPath).reduce((total, entry) => total + getDirectorySizeBytes(`${directoryPath}/${entry}`), 0);
  } catch {
    return 0;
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

function truncateSummaryText(text: string, maxLength = 140): string {
  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength - 1)}…`;
}

function normalizeSessionChain(sessionId: string, chain: SessionChainState | undefined): SessionChainState | undefined {
  const next = cloneSessionChainState(chain);
  if (!next?.onSuccess) {
    return next;
  }

  const childId = assertValidSessionId(next.onSuccess.id ?? `${sessionId}-next`);
  if (childId === sessionId) {
    throw new DeepLatchError("ERR_INVALID_PARAMS", "chain.onSuccess.id must differ from the parent session id");
  }

  return {
    status: next.status ?? "pending",
    childSessionId: next.childSessionId,
    triggeredAt: next.triggeredAt,
    error: next.error,
    onSuccess: {
      ...next.onSuccess,
      id: childId,
    },
  };
}

function buildSessionSummary(session: Session, outputLines: OutputLine[], tailLines: number): SessionSummary {
  const safeTailLines = Number.isFinite(tailLines) && tailLines > 0 ? Math.floor(tailLines) : DEFAULT_SESSION_SUMMARY_TAIL_LINES;
  const tail = outputLines.slice(-safeTailLines);
  const errorLine =
    [...outputLines].reverse().find((line) => line.type === "stderr" || SESSION_SUMMARY_PRIMARY_ERROR_PATTERN.test(line.line))
    ?? [...outputLines].reverse().find((line) => SESSION_SUMMARY_FALLBACK_ERROR_PATTERN.test(line.line));
  const lastOutputLine = [...outputLines].reverse().find((line) => line.line.trim().length > 0);
  const errorLineNumber = errorLine ? outputLines.findIndex((line) => line.sequence === errorLine.sequence) + 1 : undefined;
  const lastOutputLineNumber = lastOutputLine ? outputLines.findIndex((line) => line.sequence === lastOutputLine.sequence) + 1 : undefined;

  let headline = `Session ${session.id}`;
  let summary = `Session ${session.id} has no captured output yet.`;

  if (session.status === "running") {
    headline = `Session ${session.id} is running`;
    if (errorLine && errorLineNumber) {
      summary = `Session is still running. Latest issue at line ${errorLineNumber}: ${truncateSummaryText(errorLine.line)}. Last ${tail.length} lines attached.`;
    } else if (lastOutputLine && lastOutputLineNumber) {
      summary = `Session is still running. Latest output at line ${lastOutputLineNumber}: ${truncateSummaryText(lastOutputLine.line)}. Last ${tail.length} lines attached.`;
    } else {
      summary = `Session is still running but has not produced output yet.`;
    }
  } else if (session.status === "lost") {
    headline = `Session ${session.id} was lost`;
    if (lastOutputLine && lastOutputLineNumber) {
      summary = `Session was lost after daemon restart. Last observed output at line ${lastOutputLineNumber}: ${truncateSummaryText(lastOutputLine.line)}. Last ${tail.length} lines attached.`;
    } else {
      summary = `Session was lost after daemon restart before any output was captured.`;
    }
  } else if ((session.exitCode ?? 0) === 0 && session.failureReason === "none") {
    headline = `Session ${session.id} completed successfully`;
    if (lastOutputLine && lastOutputLineNumber) {
      summary = `Session completed successfully. Final output at line ${lastOutputLineNumber}: ${truncateSummaryText(lastOutputLine.line)}. Last ${tail.length} lines attached.`;
    } else {
      summary = `Session completed successfully with no captured output.`;
    }
  } else {
    headline = `Session ${session.id} failed`;
    if (errorLine && errorLineNumber) {
      summary = `Session failed at line ${errorLineNumber}. Error: ${truncateSummaryText(errorLine.line)}. Last ${tail.length} lines attached.`;
    } else if (lastOutputLine && lastOutputLineNumber) {
      summary = `Session exited with code ${session.exitCode ?? "unknown"} after line ${lastOutputLineNumber}: ${truncateSummaryText(lastOutputLine.line)}. Last ${tail.length} lines attached.`;
    } else {
      summary = `Session exited with code ${session.exitCode ?? "unknown"} and no captured output.`;
    }
  }

  return {
    session,
    headline,
    summary,
    outputLineCount: outputLines.length,
    errorLineNumber,
    errorLine: errorLine?.line,
    lastOutputLineNumber,
    lastOutputLine: lastOutputLine?.line,
    tail,
  };
}

function buildSessionContext(
  session: Session,
  outputLines: OutputLine[],
  events: SessionEvent[],
  sinceSequence = 0,
  nowMs = Date.now(),
): SessionContext {
  const incidents: SessionContextIncident[] = [];
  const currentSequence = events.length > 0 ? events[events.length - 1]?.sequence ?? 0 : outputLines[outputLines.length - 1]?.sequence ?? 0;
  const recentLines = outputLines.slice(-20).map((line) => line.line);
  const lastMeaningfulOutput = [...outputLines]
    .reverse()
    .find((line) => line.type === "stdout" && line.line.trim().length > 0);

  let consecutiveErrorLines: OutputLine[] = [];
  for (const line of outputLines) {
    if (CONTEXT_ERROR_LIKE_PATTERN.test(line.line)) {
      consecutiveErrorLines.push(line);
      continue;
    }

    if (consecutiveErrorLines.length >= 3) {
      const sequence = consecutiveErrorLines[0]?.sequence ?? 0;
      if (sequence > sinceSequence) {
        incidents.push({
          type: "stderr_spike",
          message: `${consecutiveErrorLines.length} consecutive error lines detected`,
          sequence,
          evidence: consecutiveErrorLines.map((entry) => entry.line).join("\n"),
        });
      }
    }
    consecutiveErrorLines = [];
  }
  if (consecutiveErrorLines.length >= 3) {
    const sequence = consecutiveErrorLines[0]?.sequence ?? 0;
    if (sequence > sinceSequence) {
      incidents.push({
        type: "stderr_spike",
        message: `${consecutiveErrorLines.length} consecutive error lines detected`,
        sequence,
        evidence: consecutiveErrorLines.map((entry) => entry.line).join("\n"),
      });
    }
  }

  const thresholdMs = session.stallThresholdMs ?? 60_000;
  let currentBlocker: string | null = null;
  if (session.status === "running") {
    const lastTimestamp = outputLines.length > 0
      ? Date.parse(outputLines[outputLines.length - 1]!.timestamp)
      : Date.parse(session.startedAt);
    if (Number.isFinite(lastTimestamp) && nowMs - lastTimestamp > thresholdMs) {
      const stalledSeconds = Math.max(1, Math.floor((nowMs - lastTimestamp) / 1_000));
      currentBlocker = `stalled ${stalledSeconds}s`;
      incidents.push({
        type: "stall",
        message: `No output observed for ${stalledSeconds}s`,
        sequence: currentSequence,
        evidence: currentBlocker,
      });
    }
  }

  const exitEvent = [...events]
    .reverse()
    .find((event) => (event.type === "exit" || (event.type === "status" && event.reason === "daemon_restart_lost")) && event.sequence > sinceSequence);
  if (exitEvent) {
    incidents.push({
      type: "exit",
      message: exitEvent.reason === "daemon_restart_lost" ? "Session lost after daemon restart" : exitEvent.data,
      sequence: exitEvent.sequence,
      evidence: exitEvent.data,
    });
  }

  const matchedPatternResult = session.contractResults?.find((result) => result.check === "pattern_matched" && result.ok && result.sequence && result.sequence > sinceSequence);
  if (matchedPatternResult) {
    incidents.push({
      type: "pattern",
      message: `Contract pattern matched: ${String(matchedPatternResult.expected)}`,
      sequence: matchedPatternResult.sequence ?? currentSequence,
      evidence: String(matchedPatternResult.actual ?? ""),
    });
  }

  const pendingConventionUpdate = getPendingConventionUpdate(session);
  if (pendingConventionUpdate && pendingConventionUpdate.sequence > sinceSequence) {
    incidents.push({
      type: "convention_updated",
      source: pendingConventionUpdate.source,
      message: pendingConventionUpdate.message,
      sequence: pendingConventionUpdate.sequence,
      evidence: pendingConventionUpdate.message,
    });
    currentBlocker = `${pendingConventionUpdate.source} updated at ${pendingConventionUpdate.timestamp} - re-read conventions before continuing`;
  }
  const sessionConventions = getSessionConventions(session);

  incidents.sort((left, right) => left.sequence - right.sequence);

  return {
    sessionId: session.id,
    status: session.status,
    sinceSequence,
    currentSequence,
    incidents,
    lastMeaningfulOutput: lastMeaningfulOutput
      ? {
          line: lastMeaningfulOutput.line,
          sequence: lastMeaningfulOutput.sequence,
        }
      : null,
    currentBlocker,
    contractStatus: session.contractStatus ?? null,
    conventionsLoaded: sessionConventions.conventions.trim().length > 0 || sessionConventions.sources.length > 0,
    conventionSources: sessionConventions.sources.map((source) => source.source),
    recentLines,
  };
}
export interface SessionManagerOptions {
  maxConcurrentSessions?: number;
  dataDir?: string;
  outputBufferSize?: number;
  ptyFactory?: SessionRuntimeOptions["ptyFactory"];
  now?: () => number;
  resourceRegistryOptions?: Omit<ResourceRegistryOptions, "dataDir" | "now">;
  contractRuntimeOptions?: SessionContractRuntimeOptions;
}

export class SessionManager extends EventEmitter {
  private readonly sessions = new Map<string, SessionRuntime>();
  private readonly disposers = new Map<string, () => void>();
  private readonly maxConcurrentSessions: number;
  private readonly dataDir: string;
  private readonly outputBufferSize: number;
  private readonly ptyFactory?: SessionRuntimeOptions["ptyFactory"];
  private readonly now?: () => number;
  private readonly contractRuntimeOptions?: SessionContractRuntimeOptions;
  private readonly auditLog: AuditLog;
  private readonly resourceRegistry: ResourceRegistry;
  private readonly conventionWatchers = new Map<string, FSWatcher[]>();
  private pruneInterval?: NodeJS.Timeout;

  public constructor(options: SessionManagerOptions = {}) {
    super();
    this.maxConcurrentSessions = options.maxConcurrentSessions ?? MAX_CONCURRENT_SESSIONS;
    this.dataDir = options.dataDir ?? getDataDir();
    this.outputBufferSize = options.outputBufferSize ?? BUFFER_SIZE;
    this.ptyFactory = options.ptyFactory;
    this.now = options.now;
    this.contractRuntimeOptions = options.contractRuntimeOptions;
    this.auditLog = new AuditLog(this.dataDir);
    this.resourceRegistry = new ResourceRegistry({
      dataDir: this.dataDir,
      now: this.now,
      ...(options.resourceRegistryOptions ?? {}),
    });
  }

  public async startSession(params: StartSessionParams): Promise<Session> {
    const cwd = params.cwd ?? process.cwd();

    if (typeof params.conventions === "string") {
      return this.startSessionInternal({
        ...params,
        cwd,
        metadata: buildConventionMetadata(params.metadata, params.conventions, []),
      });
    }

    const discovered = await discoverConventions(cwd);
    return this.startSessionInternal({
      ...params,
      cwd,
      metadata: buildConventionMetadata(params.metadata, discovered.merged, discovered.sources),
    });
  }

  private startSessionInternal(params: StartSessionParams): Session {
    const sessionId = assertValidSessionId(params.id);

    if (!params.command || params.command.trim().length === 0) {
      throw new DeepLatchError("ERR_INVALID_PARAMS", "command is required");
    }

    if (this.sessions.has(sessionId)) {
      throw new DeepLatchError("ERR_SESSION_EXISTS", `session ${sessionId} already exists`);
    }

    const runningCount = [...this.sessions.values()].filter((session) => session.getSnapshot().status === "running").length;
    if (runningCount >= this.maxConcurrentSessions) {
      throw new DeepLatchError("ERR_MAX_SESSIONS", `max concurrent sessions (${this.maxConcurrentSessions}) reached`);
    }

    const noOutputTimeoutMs = normalizeNoOutputTimeoutMs(params.noOutputTimeoutMs ?? DEFAULT_NO_OUTPUT_TIMEOUT_MS);
    const chain = normalizeSessionChain(sessionId, params.chain);

    const session = new SessionRuntime({
      id: sessionId,
      command: params.command,
      cwd: params.cwd,
      env: params.env,
      shell: params.shell,
      tags: params.tags,
      metadata: params.metadata,
      correlationId: params.correlationId,
      contract: params.contract,
      chain,
      spawnedBySessionId: params.spawnedBySessionId,
      noOutputTimeoutMs,
      stallThresholdMs: params.stallThresholdMs,
      outputBufferSize: this.outputBufferSize,
      eventLog: new EventLog(params.id, this.dataDir),
      ptyFactory: this.ptyFactory,
      now: this.now,
      contractRuntimeOptions: this.contractRuntimeOptions,
      autoStart: false,
      onSnapshotChange: (snapshot) => {
        this.persistSessionMetadata(snapshot);
      },
    });

    this.attachSession(sessionId, session);

    try {
      this.persistSessionMetadata(session.getSnapshot());
      this.restoreConventionWatchers(session.getSnapshot());
      session.startProcess();
      this.resourceRegistry.trackSession(session.getSnapshot());
      void this.resourceRegistry.pollNow().catch(() => {
        // Best-effort resource detection.
      });
      this.writeAudit({
        action: "start",
        sessionId,
        command: params.command,
      });
    } catch (error) {
      this.teardownConventionWatchers(sessionId);
      const dispose = this.disposers.get(sessionId);
      dispose?.();
      this.disposers.delete(sessionId);
      this.sessions.delete(sessionId);
      this.deletePersistedSessionMetadata(sessionId);
      throw error;
    }

    return this.withRuntimeDetails(session.getSnapshot());
  }
  public getSession(id: string): Session {
    const session = this.requireSession(id);
    return this.withRuntimeDetails(session.getSnapshot());
  }

  public listSessions(filter?: SessionListParams): Session[] {
    let sessions = [...this.sessions.values()].map((session) => this.withRuntimeDetails(session.getSnapshot()));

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
    return this.withRuntimeDetails(session.getSnapshot());
  }

  public async deleteSession(id: string): Promise<{ deleted: boolean }> {
    const session = this.requireSession(id);
    const snapshot = session.getSnapshot();

    if (session.getSnapshot().status === "running") {
      await session.stopAndWaitForExit();
    }

    const finalSnapshot = session.getSnapshot();
    session.disableSnapshotPersistence();
    this.teardownConventionWatchers(id);
    const dispose = this.disposers.get(id);
    dispose?.();
    this.disposers.delete(id);
    this.sessions.delete(id);
    this.deletePersistedSessionMetadata(id);
    this.resourceRegistry.markSessionEnded(id, finalSnapshot.endedAt);
    this.writeAudit({
      action: "delete",
      sessionId: id,
      command: snapshot.command,
      failureReason: finalSnapshot.failureReason,
    });

    return { deleted: true };
  }

  public getOutput(params: GetOutputParams): OutputLine[] {
    const session = this.requireSession(params.id);
    return session.getOutput(params.sinceSequence, params.count);
  }

  public getSessionSummary(params: GetSessionSummaryParams): SessionSummary {
    const session = this.withRuntimeDetails(this.requireSession(params.id).getSnapshot());
    const eventLog = new EventLog(params.id, this.dataDir);
    const outputLines = eventLog.readOutputLinesSync();
    return buildSessionSummary(session, outputLines, params.tailLines ?? DEFAULT_SESSION_SUMMARY_TAIL_LINES);
  }

  public getSessionContext(params: GetSessionContextParams): SessionContext {
    const session = this.withRuntimeDetails(this.requireSession(params.id).getSnapshot());
    const eventLog = new EventLog(params.id, this.dataDir);
    const outputLines = eventLog.readOutputLinesSync();
    const events = eventLog.readAllSync();
    return buildSessionContext(session, outputLines, events, params.sinceSequence ?? 0, this.now?.() ?? Date.now());
  }

  public getConventions(id: string): SessionConventions {
    const session = this.requireSession(id);
    const refreshedMetadata = refreshConventionMetadata(session.getSnapshot().metadata);
    const pendingUpdate = getPendingConventionUpdate({ ...session.getSnapshot(), metadata: refreshedMetadata });
    const acknowledgedMetadata = pendingUpdate
      ? acknowledgeConventionUpdates(refreshedMetadata, pendingUpdate.sequence)
      : refreshedMetadata;

    session.update({ metadata: acknowledgedMetadata });
    return getSessionConventions(this.withRuntimeDetails(session.getSnapshot()));
  }

  public getMemoryProposals(id: string): SessionMemoryProposals {
    return getSessionMemoryProposals(this.withRuntimeDetails(this.requireSession(id).getSnapshot()));
  }

  public sendInput(id: string, input: string, clientId?: string): { accepted: true } {
    const session = this.requireSession(id);
    session.assertDriver(clientId);
    session.sendInput(input);
    return { accepted: true };
  }

  public stopSession(id: string, signal?: string, clientId?: string): { stopped: true } {
    const session = this.requireSession(id);
    session.assertDriver(clientId);
    const snapshot = session.getSnapshot();
    session.stop(signal, "killed_by_user");
    const requestedSignal = signal ?? "SIGTERM";
    this.writeAudit({
      action: requestedSignal.toUpperCase() === "SIGKILL" ? "kill" : "stop",
      sessionId: id,
      command: snapshot.command,
      signal: requestedSignal,
      failureReason: "killed_by_user",
    });
    return { stopped: true };
  }

  public acquireSessionLease(params: LeaseSessionParams): { granted: boolean; lease?: Session["lease"] } {
    const session = this.requireSession(params.id);
    return session.acquireLease(params.clientId, params.role ?? "driver", params.ttlMs);
  }

  public observeSession(params: LeaseSessionParams): { granted: boolean; lease?: Session["lease"] } {
    const session = this.requireSession(params.id);
    return session.acquireLease(params.clientId, "observer", params.ttlMs);
  }

  public releaseSessionLease(params: ReleaseSessionParams): { released: boolean } {
    const session = this.requireSession(params.id);
    return session.releaseLease(params.clientId);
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
      resources: this.resourceRegistry.getResources(),
      host: {
        platform: process.platform,
        arch: os.arch(),
        uptimeSec: os.uptime(),
        totalMemory: os.totalmem(),
        freeMemory: os.freemem(),
      },
    };
  }

  public async pruneSessions(options: PruneSessionsParams = {}): Promise<PruneSessionsResult> {
    const now = this.now?.() ?? Date.now();
    const deleteAll = options.all ?? false;
    const dryRun = options.dryRun ?? false;
    const deletedSessions: string[] = [];
    let bytesFreed = 0;

    for (const snapshot of [...this.sessions.values()].map((session) => session.getSnapshot())) {
      if (!this.shouldPruneSession(snapshot, deleteAll, now)) {
        continue;
      }

      deletedSessions.push(snapshot.id);
      bytesFreed += this.getSessionDiskUsageBytes(snapshot.id);

      if (dryRun) {
        continue;
      }

      const session = this.sessions.get(snapshot.id);
      session?.disableSnapshotPersistence();
      this.disposers.get(snapshot.id)?.();
      this.disposers.delete(snapshot.id);
      this.sessions.delete(snapshot.id);
      this.deletePersistedSessionMetadata(snapshot.id);
      this.resourceRegistry.markSessionEnded(snapshot.id, snapshot.endedAt);
      this.writeAudit({
        action: "delete",
        sessionId: snapshot.id,
        command: snapshot.command,
        failureReason: snapshot.failureReason,
      });
    }

    return {
      dryRun,
      deletedSessions,
      bytesFreed,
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
        chaining: true,
        sessionSummaries: true,
        resourceRegistry: true,
        contracts: true,
        contextDelivery: true,
        leases: true,
        memorySync: true,
      },
    };
  }

  public async pollResources(): Promise<void> {
    await this.resourceRegistry.pollNow();
  }

  public getResources() {
    return this.resourceRegistry.getResources();
  }

  public async findResource(port: number) {
    const existing = this.resourceRegistry.findResource(port);
    if (existing) {
      return existing;
    }

    for (let attempt = 0; attempt < FIND_RESOURCE_RETRY_ATTEMPTS; attempt += 1) {
      await this.resourceRegistry.pollNow({
        targetPort: port,
        useAncestryFallback: process.platform === "win32",
        forceRefresh: true,
      }).catch(() => {
        // Best-effort refresh for on-demand callers.
      });

      const resource = this.resourceRegistry.findResource(port);
      if (resource) {
        return resource;
      }

      if (attempt < FIND_RESOURCE_RETRY_ATTEMPTS - 1) {
        await sleep(FIND_RESOURCE_RETRY_DELAY_MS);
      }
    }

    return this.resourceRegistry.findResource(port);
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

  private attachSession(id: string, session: SessionRuntime): void {
    this.sessions.set(id, session);
    this.disposers.set(
      id,
      session.onEvent((event) => {
        this.emit("event", event);
        if (event.type === "exit") {
          this.teardownConventionWatchers(id);
          this.resourceRegistry.markSessionEnded(id, session.getSnapshot().endedAt);
          this.updateMemoryProposalsIfReady(id);
          this.startChainedSessionIfReady(id);
          return;
        }

        if (event.type === "status" && event.reason === "daemon_restart_lost") {
          this.teardownConventionWatchers(id);
          this.resourceRegistry.markSessionEnded(id, session.getSnapshot().endedAt);
          return;
        }

        if (event.type === "status") {
          if (session.getSnapshot().status !== "running") {
            this.teardownConventionWatchers(id);
            this.updateMemoryProposalsIfReady(id);
          }
          this.startChainedSessionIfReady(id);
        }
      }),
    );
  }

  public bootstrapFromDisk(): void {
    const persistedSessions = readAllSessionMetadata(this.dataDir);

    for (const persisted of persistedSessions) {
      if (this.sessions.has(persisted.id)) {
        continue;
      }

      const eventLog = new EventLog(persisted.id, this.dataDir);
      const outputLines = eventLog.readOutputLinesSync();
      const events = eventLog.readAllSync();
      const initialSequence = events.length > 0 ? events[events.length - 1]?.sequence ?? 0 : 0;

      const session = new SessionRuntime({
        id: persisted.id,
        command: persisted.command,
        noOutputTimeoutMs: persisted.noOutputTimeoutMs,
        outputBufferSize: this.outputBufferSize,
        eventLog,
        ptyFactory: this.ptyFactory,
        now: this.now,
        contractRuntimeOptions: this.contractRuntimeOptions,
        autoStart: false,
        initialSession: persisted,
        initialOutputLines: outputLines,
        initialSequence,
        onSnapshotChange: (snapshot) => {
          this.persistSessionMetadata(snapshot);
        },
      });

      this.attachSession(persisted.id, session);
      this.restoreConventionWatchers(persisted);
      if (persisted.contract && persisted.contractStatus === "pending" && persisted.status !== "running") {
        void session.verifyContractIfNeeded().catch((error) => {
          logger.warn({ sessionId: persisted.id, error: error instanceof Error ? error.message : "unknown" }, "Failed to verify persisted session contract");
        });
      }
    }

    for (const session of this.sessions.values()) {
      if (session.getSnapshot().status === "running") {
        session.markLost();
      }
      const snapshot = session.getSnapshot();
      if (snapshot.status === "running") {
        this.resourceRegistry.trackSession(snapshot);
      } else {
        this.resourceRegistry.markSessionEnded(snapshot.id, snapshot.endedAt);
      }
    }

    for (const snapshot of [...this.sessions.values()].map((session) => session.getSnapshot())) {
      this.startChainedSessionIfReady(snapshot.id);
      this.updateMemoryProposalsIfReady(snapshot.id);
    }

    if (persistedSessions.length > 0) {
      logger.info({ recoveredSessions: this.sessions.size }, "Recovered persisted sessions from disk");
    }

    void this.pruneSessions().catch((error) => {
      logger.warn({ error: error instanceof Error ? error.message : "unknown" }, "Failed to prune expired sessions on startup");
    });
    this.ensureAutoPruneScheduler();
  }

  private persistSessionMetadata(snapshot: Session): void {
    try {
      writeSessionMetadata(this.dataDir, snapshot);
    } catch (error) {
      logger.warn(
        {
          sessionId: snapshot.id,
          error: error instanceof Error ? error.message : "unknown",
        },
        "Failed to persist session metadata",
      );
    }
  }

  private withRuntimeDetails(snapshot: Session): Session {
    return {
      ...snapshot,
      diskUsageBytes: this.getSessionDiskUsageBytes(snapshot.id),
      ports: this.resourceRegistry
        .getResourcesForSession(snapshot.id)
        .filter((resource) => resource.status === "open")
        .map((resource) => resource.port)
        .sort((left, right) => left - right),
    };
  }

  private getSessionDiskUsageBytes(sessionId: string): number {
    return getDirectorySizeBytes(getSessionDir(this.dataDir, sessionId));
  }

  private startChainedSessionIfReady(parentId: string): void {
    const parent = this.sessions.get(parentId);
    if (!parent) {
      return;
    }

    const snapshot = parent.getSnapshot();
    const next = snapshot.chain?.onSuccess;
    if (!next || snapshot.chain?.status !== "pending") {
      return;
    }

    if (snapshot.contract && snapshot.contractStatus !== "verified") {
      if (snapshot.contractStatus === "failed") {
        parent.markChainSkipped("contract verification failed");
      }
      return;
    }

    if (snapshot.status !== "exited" || snapshot.exitCode !== 0 || snapshot.failureReason !== "none") {
      return;
    }

    const childId = next.id;
    if (!childId) {
      parent.markChainFailed("chain.onSuccess.id is missing");
      return;
    }

    try {
      this.startSessionInternal({
        id: childId,
        command: next.command,
        cwd: next.cwd,
        env: next.env,
        shell: next.shell,
        tags: next.tags,
        metadata: next.metadata,
        noOutputTimeoutMs: next.noOutputTimeoutMs,
        correlationId: next.correlationId,
        contract: next.contract,
        stallThresholdMs: next.stallThresholdMs,
        spawnedBySessionId: parentId,
      });
      parent.markChainStarted(childId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      parent.markChainFailed(message);
      logger.warn(
        {
          sessionId: parentId,
          childSessionId: childId,
          error: message,
        },
        "Failed to trigger chained session",
      );
    }
  }

  private restoreConventionWatchers(snapshot: Session): void {
    this.teardownConventionWatchers(snapshot.id);
    const sources = getSessionConventions(snapshot).sources.filter((source) => typeof source.absolutePath === "string" && source.absolutePath.length > 0);
    if (sources.length === 0) {
      return;
    }

    const watchers: FSWatcher[] = [];
    for (const source of sources) {
      if (!source.absolutePath) {
        continue;
      }

      try {
        const sourcePath = source.absolutePath;
        const watcher = watch(sourcePath, { persistent: false }, () => {
          void this.handleConventionChange(snapshot.id, source.source);
        });
        watcher.on("error", () => {
          try {
            watcher.close();
          } catch {
            // Ignore watcher shutdown errors.
          }
        });
        watcher.unref?.();
        watchers.push(watcher);
      } catch {
        // Best effort file watching.
      }
    }

    if (watchers.length > 0) {
      this.conventionWatchers.set(snapshot.id, watchers);
    }
  }
  private teardownConventionWatchers(sessionId: string): void {
    const watchers = this.conventionWatchers.get(sessionId) ?? [];
    for (const watcher of watchers) {
      try {
        watcher.close();
      } catch {
        // Ignore watcher teardown failures.
      }
    }
    this.conventionWatchers.delete(sessionId);
  }

  private async handleConventionChange(sessionId: string, source: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }

    const refreshedMetadata = refreshConventionMetadata(session.getSnapshot().metadata);
    const event = session.recordStatusEvent(`${source} updated`);
    const update: ConventionUpdateRecord = {
      type: "convention_updated",
      source,
      sequence: event.sequence,
      message: `${source} updated`,
      timestamp: event.timestamp,
    };

    session.update({ metadata: appendConventionUpdate(refreshedMetadata, update) });
  }

  private updateMemoryProposalsIfReady(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }

    const snapshot = this.withRuntimeDetails(session.getSnapshot());
    if (snapshot.status === "running") {
      return;
    }

    const successfulCommandCount = this.listSessions()
      .filter((entry) => entry.command === snapshot.command && entry.exitCode === 0 && entry.failureReason === "none")
      .length;
    const proposals = generateMemoryProposals({
      session: snapshot,
      resources: this.resourceRegistry.getResourcesForSession(snapshot.id),
      successfulCommandCount,
    });

    session.update({ metadata: setMemoryProposals(snapshot.metadata, proposals) });
  }

  private shouldPruneSession(session: Session, deleteAll: boolean, now: number): boolean {
    if (session.status === "running") {
      return false;
    }

    if (deleteAll) {
      return true;
    }

    if (!session.endedAt) {
      return false;
    }

    const endedAtMs = Date.parse(session.endedAt);
    if (Number.isNaN(endedAtMs)) {
      return false;
    }

    return endedAtMs <= now - SESSION_RETENTION_MS;
  }

  private ensureAutoPruneScheduler(): void {
    if (this.pruneInterval) {
      return;
    }

    this.pruneInterval = setInterval(() => {
      void this.pruneSessions().catch((error) => {
        logger.warn({ error: error instanceof Error ? error.message : "unknown" }, "Failed to prune expired sessions");
      });
    }, AUTO_PRUNE_INTERVAL_MS);

    this.pruneInterval.unref?.();
  }

  private deletePersistedSessionMetadata(sessionId: string): void {
    try {
      deleteSessionMetadata(this.dataDir, sessionId);
    } catch (error) {
      logger.warn(
        {
          sessionId,
          error: error instanceof Error ? error.message : "unknown",
        },
        "Failed to delete session metadata",
      );
    }
  }

  private writeAudit(entry: {
    action: "start" | "stop" | "kill" | "delete";
    sessionId: string;
    command?: string;
    signal?: string;
    failureReason?: FailureReason;
  }): void {
    try {
      this.auditLog.append(entry);
    } catch (error) {
      logger.warn(
        {
          sessionId: entry.sessionId,
          action: entry.action,
          error: error instanceof Error ? error.message : "unknown",
        },
        "Failed to append audit log entry",
      );
    }
  }
}

export type { PtyLike };
