import React from "react";
import { Box, Text } from "ink";
import Gradient from "ink-gradient";
import { DEEPLATCH_VERSION } from "../../shared/version.js";
import { DEEPLATCH_WORDMARK } from "./mascot.js";
import { buildSplashLayout } from "./branding.js";

interface SplashIntroProps {
  width: number;
  conventionHint?: string;
}

export function SplashIntro({ width, conventionHint }: SplashIntroProps): React.ReactElement {
  const layout = buildSplashLayout(width);

  if (layout.tier === "compact") {
    return (
      <Box flexDirection="column" marginBottom={1}>
        <Gradient colors={["#22d3ee", "#14b8a6"]}>
          <Text>{layout.primaryLines[0]}</Text>
        </Gradient>
        {layout.primaryLines.slice(1).map((line) => (
          <Text key={line}>{line}</Text>
        ))}
        {conventionHint ? <Text dimColor>{conventionHint}</Text> : null}
      </Box>
    );
  }

  if (layout.tier === "medium") {
    return (
      <Box borderStyle="double" borderColor="cyan" paddingX={2} paddingY={0} flexDirection="column" marginBottom={1}>
        <Gradient colors={["#22d3ee", "#14b8a6"]}>
          <Text>{`DEEPLATCH v${DEEPLATCH_VERSION}`}</Text>
        </Gradient>
        <Box marginTop={1}>
          <Gradient colors={["#67e8f9", "#14b8a6"]}>
            <Text>{DEEPLATCH_WORDMARK}</Text>
          </Gradient>
        </Box>
        <Box marginTop={1} flexDirection="column">
          {layout.primaryLines.slice(1).map((line) => (
            <Text key={line} dimColor={line === "Type /help to get started"}>{line}</Text>
          ))}
          {conventionHint ? <Text dimColor>{conventionHint}</Text> : null}
        </Box>
      </Box>
    );
  }

  return (
    <Box borderStyle="double" borderColor="cyan" paddingX={2} paddingY={0} flexDirection="column" marginBottom={1}>
        <Gradient colors={["#22d3ee", "#14b8a6"]}>
          <Text>{`DEEPLATCH v${DEEPLATCH_VERSION}`}</Text>
        </Gradient>
        <Box marginTop={1}>
          <Gradient colors={["#67e8f9", "#14b8a6"]}>
            <Text>{DEEPLATCH_WORDMARK}</Text>
          </Gradient>
        </Box>
        <Box marginTop={1} flexDirection="column">
          <Text>Persistent runtime for AI agents</Text>
          <Text dimColor>Detach, return, and resume with context</Text>
          <Text dimColor>Type /help to get started</Text>
          {conventionHint ? <Text dimColor>{conventionHint}</Text> : null}
        </Box>
    </Box>
  );
}
