export type FeedKind = "system" | "info" | "stdout" | "stderr" | "success" | "error" | "command" | "shell";

export interface FeedEntry {
  id: string;
  kind: FeedKind;
  lines: string[];
  timestamp: number;
}

export interface PendingOperation {
  kind: "logs" | "wait" | "shell";
  label: string;
  startedAt: number;
  cancel: () => void;
  sessionId?: string;
}
