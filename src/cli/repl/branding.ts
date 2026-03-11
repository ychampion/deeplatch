import { DEEPLATCH_VERSION } from "../../shared/version.js";

export type SplashTier = "wide" | "medium" | "compact";

export interface SplashLayout {
  tier: SplashTier;
  mascotLines: string[];
  primaryLines: string[];
  secondaryLines: string[];
  height: number;
}

const WIDE_MIN_COLUMNS = 100;
const MEDIUM_MIN_COLUMNS = 72;

export function selectSplashTier(width: number): SplashTier {
  if (width >= WIDE_MIN_COLUMNS) {
    return "wide";
  }

  if (width >= MEDIUM_MIN_COLUMNS) {
    return "medium";
  }

  return "compact";
}

export function buildSplashLayout(width: number): SplashLayout {
  const tier = selectSplashTier(width);
  const mascotLines: string[] = [];

  if (tier === "compact") {
    const primaryLines = [
      `DEEPLATCH v${DEEPLATCH_VERSION}`,
      "Persistent runtime for AI agents",
      "Type /help to get started",
    ];

    return {
      tier,
      mascotLines,
      primaryLines,
      secondaryLines: [],
      height: primaryLines.length,
    };
  }

  const primaryLines = [
    `DEEPLATCH v${DEEPLATCH_VERSION}`,
    "Persistent runtime for AI agents",
    "Detach, return, and resume with context",
    "Type /help to get started",
  ];

  return {
    tier,
    mascotLines,
    primaryLines,
    secondaryLines: [],
    height: primaryLines.length + 2,
  };
}
