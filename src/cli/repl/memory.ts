import { existsSync, readFileSync } from "node:fs";
import { appendFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { discoverConventionSources } from "../../shared/conventions.js";
import type { MemoryProposal } from "../../shared/types.js";
import { detectProjectBlueprint, discoverRepoConfig, resolveRepoRoot, type DetectedProjectType, type RepoServiceConfig } from "./repo-config.js";

interface StarterAgentsOptions {
  projectTypes?: DetectedProjectType[];
  services?: RepoServiceConfig[];
}

function findNearestPackageJson(startDir: string): string | null {
  const root = resolveRepoRoot(startDir);
  let current = path.resolve(startDir);

  while (true) {
    const candidate = path.join(current, "package.json");
    if (existsSync(candidate)) {
      return candidate;
    }
    if (current === root) {
      break;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return null;
}

function formatProjectTypes(projectTypes: DetectedProjectType[]): string {
  if (projectTypes.length === 0) {
    return "Unknown";
  }

  return projectTypes.map((type) => {
    switch (type) {
      case "node":
        return "Node.js";
      case "rust":
        return "Rust";
      case "python":
        return "Python";
      case "go":
        return "Go";
      case "docker-compose":
        return "Docker Compose";
      default:
        return type;
    }
  }).join(", ");
}

function formatService(service: RepoServiceConfig): string {
  const portPart = service.port ? ` (port ${service.port})` : "";
  return `- ${service.id}: \`${service.command}\`${portPart}`;
}

export function getConventionHint(startDir: string): string {
  const sources = discoverConventionSources(startDir);
  if (sources.length === 0) {
    return "No AGENTS.md found — run /init to create one";
  }

  const first = sources[0]!;
  const lineCount = first.content.length === 0 ? 0 : first.content.split(/\r?\n/).length;
  const suffix = sources.length > 1 ? `, +${sources.length - 1} more` : "";
  return `Conventions loaded from ${first.source} (${lineCount} lines${suffix})`;
}

function buildStarterAgentsContent(
  startDir: string,
  projectTypes: DetectedProjectType[],
  services: RepoServiceConfig[],
): string {
  const packageJsonPath = findNearestPackageJson(startDir);
  const commandLines: string[] = [];

  if (packageJsonPath && existsSync(packageJsonPath)) {
    try {
      const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8")) as { scripts?: Record<string, string> };
      for (const [name, command] of Object.entries(pkg.scripts ?? {})) {
        commandLines.push(`- ${name}: \`${command}\``);
      }
    } catch {
      // Ignore malformed package.json while generating starter guidance.
    }
  }

  return [
    "# AGENTS.md",
    "",
    "## DeepLatch Instructions",
    "- This repo is bootstrapped for DeepLatch-managed long-running workflows.",
    "- Reuse tracked services before starting duplicates.",
    "- Prefer `get_context` or `get_session_summary` before dumping raw output.",
    "- Use `find_resource({ port })` or `get_resources()` before starting another server.",
    "- Use `start_session`, `wait_for`, and `subscribe` for long-running work.",
    "- Re-read conventions with `get_conventions` if DeepLatch reports `convention_updated`.",
    "- Review `get_memory_proposals` after successful sessions to capture stable repo knowledge.",
    "",
    "## Project Types",
    `- ${formatProjectTypes(projectTypes)}`,
    "",
    "## DeepLatch Services",
    ...(services.length > 0 ? services.map(formatService) : ["- No .deeplatch/config.json services were detected."]),
    "",
    "## Useful Commands",
    ...(commandLines.length > 0 ? commandLines : ["- No package.json scripts were detected nearby."]),
    "",
    "## Notes",
    "- This file is optional; DeepLatch continues to run normally if it does not exist.",
    "- Add repo-specific build, test, and runtime expectations here as you learn them.",
    "",
  ].join("\n");
}

export async function writeStarterAgentsMd(
  startDir: string,
  options: StarterAgentsOptions = {},
): Promise<{ path: string; created: boolean }> {
  const rootDir = resolveRepoRoot(startDir);
  const target = path.join(rootDir, "AGENTS.md");
  if (existsSync(target)) {
    return { path: target, created: false };
  }

  const repoConfig = await discoverRepoConfig(rootDir);
  const projectDetection = options.projectTypes ? null : await detectProjectBlueprint(rootDir);
  const services = options.services ?? repoConfig?.config.services ?? [];
  const projectTypes = options.projectTypes ?? projectDetection?.projectTypes ?? [];

  const content = buildStarterAgentsContent(rootDir, projectTypes, services);
  await writeFile(target, `${content}\n`, "utf8");
  return { path: target, created: true };
}

function findExistingConventionsFile(startDir: string): string | null {
  const root = resolveRepoRoot(startDir);
  let current = path.resolve(startDir);

  while (true) {
    const candidate = path.join(current, ".deeplatch", "conventions.md");
    if (existsSync(candidate)) {
      return candidate;
    }
    if (current === root) {
      break;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return null;
}

export async function applyMemoryProposals(
  startDir: string,
  proposals: MemoryProposal[],
): Promise<{ path: string; applied: number } | null> {
  const target = findExistingConventionsFile(startDir);
  if (!target) {
    return null;
  }

  const existing = readFileSync(target, "utf8");
  const unique = proposals.filter((proposal) => !existing.includes(proposal.suggestion));
  if (unique.length === 0) {
    return { path: target, applied: 0 };
  }

  const block = [
    "",
    "## Accepted Memory Proposals",
    ...unique.map((proposal) => `- ${proposal.suggestion}`),
    "",
  ].join("\n");
  await appendFile(target, block, "utf8");
  return { path: target, applied: unique.length };
}