export type SessionStatus = "running" | "exited" | "lost";

export type ContractStatus = "pending" | "verified" | "failed";

export type FailureReason =
  | "none"
  | "exit_code_nonzero"
  | "signal_terminated"
  | "killed_by_user"
  | "daemon_restart_lost"
  | "no_output_timeout"
  | "resource_limit"
  | "contract_violation"
  | "lease_conflict";

export type EventType = "stdout" | "stderr" | "status" | "exit" | "error";

export interface SessionEvent {
  type: EventType;
  sessionId: string;
  timestamp: string;
  data: string;
  sequence: number;
  correlationId?: string;
  reason?: FailureReason;
}

export interface OutputLine {
  sequence: number;
  timestamp: string;
  type: "stdout" | "stderr";
  line: string;
}

export interface ChainedSessionSpec {
  id?: string;
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  shell?: string;
  tags?: Record<string, string>;
  metadata?: Record<string, unknown>;
  noOutputTimeoutMs?: number;
  correlationId?: string;
  contract?: SessionContract;
  stallThresholdMs?: number;
}

export interface SessionContract {
  exit_code?: number;
  file_exists?: string[];
  pattern_matched?: string;
  http_healthy?: string;
  command?: string;
}

export interface ContractCheckResult {
  check: "exit_code" | "file_exists" | "pattern_matched" | "http_healthy" | "command";
  ok: boolean;
  expected: unknown;
  actual: unknown;
  details?: string;
  sequence?: number;
}

export interface SessionLease {
  owner: string;
  role: "driver" | "observer";
  acquiredAt: number;
  expiresAt: number;
}

export interface SessionResource {
  port: number;
  pid: number;
  sessionId: string;
  command: string;
  detectedAt: string;
  status: "open" | "closed";
  closedAt?: string;
}

export interface ConventionSource {
  source: string;
  content: string;
  absolutePath?: string;
  path?: string;
}

export interface ConventionUpdateRecord {
  type: "convention_updated";
  source: string;
  sequence: number;
  message: string;
  timestamp: string;
}

export type ConventionUpdate = ConventionUpdateRecord;

export interface MemoryProposal {
  suggestion: string;
  source: string;
  confidence: "high" | "medium";
}

export interface SessionContextIncident {
  type: "stderr_spike" | "stall" | "pattern" | "exit" | "contract_fail" | "convention_updated";
  message: string;
  sequence: number;
  evidence: string;
  source?: string;
}

export interface SessionContext {
  sessionId: string;
  status: SessionStatus;
  sinceSequence: number;
  currentSequence: number;
  incidents: SessionContextIncident[];
  lastMeaningfulOutput: { line: string; sequence: number } | null;
  currentBlocker: string | null;
  contractStatus: ContractStatus | null;
  conventionsLoaded: boolean;
  conventionSources: string[];
  recentLines: string[];
}

export interface SessionChainState {
  onSuccess?: ChainedSessionSpec;
  status?: "pending" | "started" | "failed" | "skipped";
  childSessionId?: string;
  triggeredAt?: string;
  error?: string;
  reason?: string;
}

export interface Session {
  id: string;
  command: string;
  cwd?: string;
  status: SessionStatus;
  exitCode?: number;
  signal?: string;
  pid?: number;
  startedAt: string;
  endedAt?: string;
  tags: Record<string, string>;
  metadata: Record<string, unknown>;
  backendType: "local-pty";
  failureReason: FailureReason;
  noOutputTimeoutMs: number;
  stallThresholdMs?: number;
  correlationId?: string;
  diskUsageBytes?: number;
  ports?: number[];
  contract?: SessionContract;
  contractStatus?: ContractStatus | null;
  contractResults?: ContractCheckResult[];
  chain?: SessionChainState;
  spawnedBySessionId?: string;
  lease?: SessionLease;
  observers?: SessionLease[];
}

export interface StartSessionParams {
  id: string;
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  shell?: string;
  tags?: Record<string, string>;
  metadata?: Record<string, unknown>;
  conventions?: string;
  noOutputTimeoutMs?: number;
  stallThresholdMs?: number;
  correlationId?: string;
  contract?: SessionContract;
  chain?: SessionChainState;
  spawnedBySessionId?: string;
}

export interface GetOutputParams {
  id: string;
  sinceSequence?: number;
  count?: number;
}

export interface GetSessionSummaryParams {
  id: string;
  tailLines?: number;
}

export interface GetSessionContextParams {
  id: string;
  sinceSequence?: number;
}

export interface GetConventionsParams {
  id: string;
}

export interface GetMemoryProposalsParams {
  id: string;
}

export interface SessionSummary {
  session: Session;
  headline: string;
  summary: string;
  outputLineCount: number;
  errorLineNumber?: number;
  errorLine?: string;
  lastOutputLineNumber?: number;
  lastOutputLine?: string;
  tail: OutputLine[];
}

export interface SessionConventions {
  sessionId: string;
  conventions: string;
  sources: ConventionSource[];
}

export interface SessionMemoryProposals {
  sessionId: string;
  proposals: MemoryProposal[];
}

export interface SessionListParams {
  status?: SessionStatus;
  tag?: string;
}

export interface SendInputParams {
  id: string;
  input: string;
}

export interface WaitForParams {
  id: string;
  pattern: string;
  timeoutMs?: number;
  flags?: string;
}

export interface WaitForResult {
  matched: boolean;
  line?: string;
  sequence?: number;
  elapsedMs: number;
}

export interface PruneSessionsParams {
  all?: boolean;
  dryRun?: boolean;
}

export interface PruneSessionsResult {
  dryRun: boolean;
  deletedSessions: string[];
  bytesFreed: number;
}

export interface FindResourceParams {
  port: number;
}

export interface LeaseSessionParams {
  id: string;
  clientId: string;
  role?: "driver" | "observer";
  ttlMs?: number;
}

export interface ReleaseSessionParams {
  id: string;
  clientId: string;
}

export interface Snapshot {
  sessions: Session[];
  resources?: SessionResource[];
  host: {
    platform: NodeJS.Platform;
    arch: string;
    uptimeSec: number;
    totalMemory: number;
    freeMemory: number;
  };
}

export interface Capabilities {
  backendTypes: Array<"local-pty">;
  limits: {
    maxConcurrentSessions: number;
    bufferSize: number;
    maxSendInputBytes: number;
    maxSendInputCallsPerSec: number;
  };
  timeouts: {
    noOutputTimeoutDefaultMs: number;
    noOutputTimeoutMinMs: number;
    waitForDefaultMs: number;
    waitForMaxMs: number;
  };
  features: {
    waitFor: boolean;
    chaining: boolean;
    sessionSummaries: boolean;
    resourceRegistry?: boolean;
    contracts?: boolean;
    contextDelivery?: boolean;
    leases?: boolean;
    memorySync?: boolean;
  };
};

export type SessionUpdatePatch = {
  tags?: Record<string, string>;
  metadata?: Record<string, unknown>;
};
