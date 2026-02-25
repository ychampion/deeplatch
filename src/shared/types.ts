export type SessionStatus = "running" | "exited" | "lost";

export type FailureReason =
  | "none"
  | "exit_code_nonzero"
  | "signal_terminated"
  | "killed_by_user"
  | "daemon_restart_lost"
  | "no_output_timeout"
  | "resource_limit";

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

export interface Session {
  id: string;
  command: string;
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
  correlationId?: string;
}

export interface StartSessionParams {
  id: string;
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  shell?: string;
  tags?: Record<string, string>;
  metadata?: Record<string, unknown>;
  noOutputTimeoutMs?: number;
  correlationId?: string;
}

export interface GetOutputParams {
  id: string;
  sinceSequence?: number;
  count?: number;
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

export interface Snapshot {
  sessions: Session[];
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
  };
}

export type SessionUpdatePatch = {
  tags?: Record<string, string>;
  metadata?: Record<string, unknown>;
};
