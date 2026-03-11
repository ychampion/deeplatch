import React from "react";
import { Box, Text } from "ink";
import type { FeedEntry, PendingOperation } from "./types.js";

interface OutputFeedProps {
  entries: FeedEntry[];
  pendingOperation?: PendingOperation;
  maxLines: number;
}

function colorForKind(kind: FeedEntry["kind"]): string | undefined {
  switch (kind) {
    case "success":
      return "green";
    case "error":
      return "red";
    case "stderr":
      return "yellow";
    case "info":
    case "shell":
      return "cyan";
    case "command":
      return "magenta";
    default:
      return undefined;
  }
}

export function OutputFeed({ entries, pendingOperation, maxLines }: OutputFeedProps): React.ReactElement {
  const flattened = entries.flatMap((entry) =>
    entry.lines.map((line, index) => ({
      key: `${entry.id}-${index}`,
      text: line,
      color: colorForKind(entry.kind),
      dimColor: entry.kind === "system",
    })),
  );

  if (pendingOperation) {
    flattened.push({
      key: `pending-${pendingOperation.kind}`,
      text: pendingOperation.label,
      color: "cyan",
      dimColor: false,
    });
  }

  const visible = flattened.slice(-maxLines);

  return (
    <Box flexDirection="column" flexGrow={1}>
      {visible.map((line) => (
        <Text key={line.key} color={line.color} dimColor={line.dimColor}>
          {line.text}
        </Text>
      ))}
    </Box>
  );
}