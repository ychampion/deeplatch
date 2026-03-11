const NATURAL_PATTERNS: Array<{ pattern: RegExp; toSlash: (...matches: string[]) => string }> = [
  {
    pattern: /^start\s+(.+)$/i,
    toSlash: (command) => `/start ${command.trim()}`,
  },
  {
    pattern: /^logs?\s+([\w.-]+)$/i,
    toSlash: (id) => `/logs ${id}`,
  },
  {
    pattern: /^summary\s+([\w.-]+)$/i,
    toSlash: (id) => `/summary ${id}`,
  },
  {
    pattern: /^stop\s+([\w.-]+)$/i,
    toSlash: (id) => `/stop ${id}`,
  },
  {
    pattern: /^kill\s+([\w.-]+)$/i,
    toSlash: (id) => `/kill ${id}`,
  },
  {
    pattern: /^wait\s+for\s+([\w.-]+)\s+(.+)$/i,
    toSlash: (id, pattern) => `/wait ${id} ${pattern.trim()}`,
  },
  {
    pattern: /^(?:what'?s\s+running|what\s+is\s+running|running)$/i,
    toSlash: () => "/list --running",
  },
  {
    pattern: /^list$/i,
    toSlash: () => "/list",
  },
];

export function parseNaturalInput(input: string): string | undefined {
  const trimmed = input.trim();
  if (!trimmed) {
    return undefined;
  }

  for (const candidate of NATURAL_PATTERNS) {
    const match = trimmed.match(candidate.pattern);
    if (match) {
      return candidate.toSlash(...match.slice(1));
    }
  }

  return undefined;
}
