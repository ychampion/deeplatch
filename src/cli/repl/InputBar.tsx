import React from "react";
import { Box, Text } from "ink";

interface InputBarProps {
  value: string;
  multiline: boolean;
}

export function InputBar({ value, multiline }: InputBarProps): React.ReactElement {
  const lines = value.length > 0 ? value.split("\n") : [""];

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="gray">
      {lines.map((line, index) => (
        <Text key={`${index}-${line.length}`}>
          {index === 0 ? "> " : multiline ? "| " : "  "}
          {line}
          {index === lines.length - 1 ? "_" : ""}
        </Text>
      ))}
    </Box>
  );
}