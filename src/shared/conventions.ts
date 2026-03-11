import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ConventionSource } from "./types.js";

export const CONVENTION_FILE_PRIORITY = [
  ".deeplatch/conventions.md",
  "AGENTS.md",
  "CLAUDE.md",
  ".cursorrules",
  "COPILOT-INSTRUCTIONS.md",
] as const;

function normalizeContent(content: string): string {
  return content.replace(/\r\n/g, "\n").trimEnd();
}

export function findGitRoot(startDir: string): string {
  let current = path.resolve(startDir);
  while (true) {
    if (existsSync(path.join(current, ".git"))) {
      return current;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return current;
    }
    current = parent;
  }
}

function buildSourceLabel(rootDir: string, filePath: string): string {
  const relative = path.relative(rootDir, filePath).replace(/\\/g, "/");
  if (!relative || relative.startsWith("../")) {
    return path.basename(filePath);
  }
  return relative;
}

export function discoverConventionSources(startDir: string): ConventionSource[] {
  const repoRoot = findGitRoot(startDir);
  const sources: ConventionSource[] = [];
  const seen = new Set<string>();
  let current = path.resolve(startDir);

  while (true) {
    for (const relativeFile of CONVENTION_FILE_PRIORITY) {
      const candidate = path.join(current, relativeFile);
      if (!existsSync(candidate) || seen.has(candidate)) {
        continue;
      }

      seen.add(candidate);
      sources.push({
        source: buildSourceLabel(repoRoot, candidate),
        content: normalizeContent(readFileSync(candidate, "utf8")),
        absolutePath: candidate,
        path: candidate,
      });
    }

    if (current === repoRoot) {
      break;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return sources;
}

export function mergeConventionSources(sources: ConventionSource[]): string {
  return sources
    .map((source) => `## ${source.source}\n\n${source.content}`)
    .join("\n\n");
}

export function discoverConventions(startDir: string): { merged: string; conventions: string; sources: ConventionSource[]; rootDir: string } {
  const rootDir = findGitRoot(startDir);
  const sources = discoverConventionSources(startDir);
  const merged = mergeConventionSources(sources);
  return {
    merged,
    conventions: merged,
    sources,
    rootDir,
  };
}

export function refreshConventionSources(sources: ConventionSource[]): ConventionSource[] {
  return sources.map((source) => ({
    ...source,
    content: (source.absolutePath && existsSync(source.absolutePath))
      ? normalizeContent(readFileSync(source.absolutePath, "utf8"))
      : (source.path && existsSync(source.path) ? normalizeContent(readFileSync(source.path, "utf8")) : source.content),
  }));
}
