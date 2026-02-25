export const DATA_DIR_NAME = ".deeplatch";
export const SESSION_DIR_NAME = "sessions";

export const BUFFER_SIZE = 10_000;
export const MAX_CONCURRENT_SESSIONS = 50;
export const DEFAULT_SIGNAL = "SIGTERM";

export const DEFAULT_NO_OUTPUT_TIMEOUT_MS = 0;
export const MIN_NO_OUTPUT_TIMEOUT_MS = 1_000;

export const MAX_SEND_INPUT_BYTES = 64 * 1024;
export const MAX_SEND_INPUT_CALLS_PER_SEC = 100;

export const DEFAULT_WAIT_FOR_TIMEOUT_MS = 30_000;
export const MAX_WAIT_FOR_TIMEOUT_MS = 600_000;

export const IPC_METHODS = {
  SESSION_START: "session.start",
  SESSION_GET: "session.get",
  SESSION_LIST: "session.list",
  SESSION_UPDATE: "session.update",
  SESSION_DELETE: "session.delete",
  SESSION_GET_OUTPUT: "session.getOutput",
  SESSION_SUBSCRIBE: "session.subscribe",
  SESSION_UNSUBSCRIBE: "session.unsubscribe",
  SESSION_STOP: "session.stop",
  SESSION_SEND_INPUT: "session.sendInput",
  SESSION_WAIT_FOR: "session.waitFor",
  SYSTEM_SNAPSHOT: "system.snapshot",
  SYSTEM_CAPABILITIES: "system.capabilities",
  SYSTEM_PING: "system.ping",
} as const;

export const IPC_NOTIFICATION_METHODS = {
  SESSION_EVENT: "session.event",
} as const;
