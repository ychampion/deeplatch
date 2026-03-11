import path from "node:path";
import { detectProjectBlueprint, discoverRepoConfig, resolveRepoRoot, buildStarterRepoConfig, writeStarterRepoConfig, type DetectedProjectType, type RepoServiceConfig } from "./repo-config.js";
import { writeStarterAgentsMd } from "./memory.js";

export interface BootstrapProjectResult {
  rootDir: string;
  projectTypes: DetectedProjectType[];
  services: RepoServiceConfig[];
  configPath: string;
  configCreated: boolean;
  agentsPath: string;
  agentsCreated: boolean;
}

function formatProjectTypes(projectTypes: DetectedProjectType[]): string {
  if (projectTypes.length === 0) {
    return "none";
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

export async function bootstrapProject(startDir: string): Promise<BootstrapProjectResult> {
  const rootDir = resolveRepoRoot(startDir);
  const detection = await detectProjectBlueprint(rootDir);

  const existingConfig = await discoverRepoConfig(rootDir);
  const config = existingConfig?.config ?? await buildStarterRepoConfig(rootDir);
  const configPath = existingConfig?.path ?? await writeStarterRepoConfig(rootDir, config);
  const configCreated = !existingConfig;

  const agents = await writeStarterAgentsMd(rootDir, {
    projectTypes: detection.projectTypes,
    services: config.services,
  });

  return {
    rootDir,
    projectTypes: detection.projectTypes,
    services: config.services,
    configPath,
    configCreated,
    agentsPath: agents.path,
    agentsCreated: agents.created,
  };
}

export function formatBootstrapSummary(result: BootstrapProjectResult): string[] {
  return [
    "DeepLatch project bootstrap complete.",
    `- Root: ${result.rootDir}`,
    `- Project types: ${formatProjectTypes(result.projectTypes)}`,
    `- Config: ${result.configCreated ? "created" : "using existing"} ${path.normalize(result.configPath)}`,
    `- AGENTS.md: ${result.agentsCreated ? "created" : "using existing"} ${path.normalize(result.agentsPath)}`,
    "- Services:",
    ...(result.services.length > 0
      ? result.services.map(formatService)
      : ["- No runnable services were detected. Edit .deeplatch/config.json manually."]),
  ];
}
