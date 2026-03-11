import React from "react";
import { Text, useStdout } from "ink";

interface StatusBarProps {
  version: string;
  daemonRunning: boolean;
  sessionCount: number;
  totalDiskBytes: number;
  activeSessionId?: string;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) {
    return "0 B";
  }

  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function truncate(value: string, width: number): string {
  if (value.length <= width) {
    return value;
  }

  if (width <= 3) {
    return value.slice(0, width);
  }

  return `${value.slice(0, width - 3)}...`;
}

export function StatusBar({ version, daemonRunning, sessionCount, totalDiskBytes, activeSessionId }: StatusBarProps): React.ReactElement {
  const { stdout } = useStdout();
  const width = stdout.columns ?? 100;
  const context = activeSessionId ? `  |  Context: ${activeSessionId}` : "";
  const line = daemonRunning
    ? `DeepLatch v${version}  |  Daemon: ● RUNNING  |  ${sessionCount} sessions  |  Disk: ${formatBytes(totalDiskBytes)}${context}`
    : `DeepLatch v${version}  |  Daemon: ○ OFFLINE  |  run /daemon start${context}`;

  return <Text>{truncate(line, width)}</Text>;
}