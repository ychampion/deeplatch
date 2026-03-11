import { existsSync, readFileSync } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SessionContract } from "../../shared/types.js";

export interface RepoServiceConfig {
  id: string;
  command: string;
  port?: number;
  healthCheck?: string;
  autoStart?: boolean;
  contract?: SessionContract;
}

export interface DeepLatchRepoConfig {
  services: RepoServiceConfig[];
  retention?: string;
  maxDiskMB?: number;
}

export interface DiscoveredRepoConfig {
  path: string;
  rootDir: string;
  config: DeepLatchRepoConfig;
}

export type DetectedProjectType = "node" | "rust" | "python" | "go" | "docker-compose";

export interface ProjectDetection {
  rootDir: string;
  projectTypes: DetectedProjectType[];
  services: RepoServiceConfig[];
}

function findGitRoot(startDir: string): string {
  const initial = path.resolve(startDir);
  let current = initial;
  while (true) {
    if (existsSync(path.join(current, ".git"))) {
      return current;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return initial;
    }
    current = parent;
  }
}

function prefersBun(rootDir: string, packageManager?: string): boolean {
  return (
    existsSync(path.join(rootDir, "bun.lock"))
    || existsSync(path.join(rootDir, "bun.lockb"))
    || packageManager?.startsWith("bun@")
    || false
  );
}

function withHttpContract(service: RepoServiceConfig, port = 8111): RepoServiceConfig {
  return {
    ...service,
    port,
    healthCheck: `http://127.0.0.1:${port}`,
    autoStart: false,
    contract: {
      ...(service.contract ?? {}),
      http_healthy: `http://127.0.0.1:${port}`,
    },
  };
}

function dedupeServices(services: RepoServiceConfig[]): RepoServiceConfig[] {
  const seen = new Set<string>();
  const deduped: RepoServiceConfig[] = [];

  for (const service of services) {
    const key = `${service.id}:${service.command}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(service);
  }

  return deduped;
}

async function pathExists(candidate: string): Promise<boolean> {
  try {
    await stat(candidate);
    return true;
  } catch {
    return false;
  }
}

function readFileIfExists(candidate: string): string | null {
  if (!existsSync(candidate)) {
    return null;
  }
  return readFileSync(candidate, "utf8");
}

function detectNodeServices(rootDir: string): RepoServiceConfig[] {
  const packageJsonPath = path.join(rootDir, "package.json");
  if (!existsSync(packageJsonPath)) {
    return [];
  }

  try {
    const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8")) as { scripts?: Record<string, string>; packageManager?: string };
    const useBun = prefersBun(rootDir, pkg.packageManager);
    const services: RepoServiceConfig[] = [];

    if (pkg.scripts?.dev || pkg.scripts?.start) {
      services.push(withHttpContract({
        id: "dev-server",
        command: pkg.scripts.dev ? (useBun ? "bun run dev" : "npm run dev") : (useBun ? "bun run start" : "npm start"),
      }));
    }

    if (pkg.scripts?.api) {
      services.push(withHttpContract({
        id: "api",
        command: useBun ? "bun run api" : "npm run api",
      }));
    }

    return services;
  } catch {
    return [];
  }
}

function detectRustServices(rootDir: string): RepoServiceConfig[] {
  const cargoToml = readFileIfExists(path.join(rootDir, "Cargo.toml"));
  if (!cargoToml) {
    return [];
  }

  const looksLikeServer = /(axum|actix-web|rocket|warp|poem|salvo)/i.test(cargoToml);
  const service: RepoServiceConfig = {
    id: "rust-app",
    command: "cargo run",
    autoStart: false,
  };

  return [looksLikeServer ? withHttpContract(service) : service];
}

async function detectPythonServices(rootDir: string): Promise<RepoServiceConfig[]> {
  const requirements = readFileIfExists(path.join(rootDir, "requirements.txt"));
  if (!requirements) {
    return [];
  }

  const lower = requirements.toLowerCase();
  const managePyExists = await pathExists(path.join(rootDir, "manage.py"));
  const mainPyExists = await pathExists(path.join(rootDir, "main.py"));
  const appPyExists = await pathExists(path.join(rootDir, "app.py"));
  const serverPyExists = await pathExists(path.join(rootDir, "server.py"));

  if (managePyExists || lower.includes("django")) {
    return [withHttpContract({
      id: "django-server",
      command: "python manage.py runserver 127.0.0.1:8111",
    })];
  }

  if (lower.includes("fastapi") || lower.includes("uvicorn")) {
    const moduleRef = mainPyExists ? "main:app" : appPyExists ? "app:app" : "main:app";
    return [withHttpContract({
      id: "python-api",
      command: `python -m uvicorn ${moduleRef} --host 127.0.0.1 --port 8111`,
    })];
  }

  if (lower.includes("flask")) {
    if (appPyExists) {
      return [{
        id: "flask-app",
        command: "python app.py",
        autoStart: false,
      }];
    }

    return [{
      id: "flask-app",
      command: "python -m flask run",
      autoStart: false,
    }];
  }

  if (mainPyExists) {
    return [{ id: "python-app", command: "python main.py", autoStart: false }];
  }
  if (appPyExists) {
    return [{ id: "python-app", command: "python app.py", autoStart: false }];
  }
  if (serverPyExists) {
    return [{ id: "python-app", command: "python server.py", autoStart: false }];
  }

  return [];
}

async function detectGoServices(rootDir: string): Promise<RepoServiceConfig[]> {
  const goMod = readFileIfExists(path.join(rootDir, "go.mod"));
  if (!goMod) {
    return [];
  }

  if (await pathExists(path.join(rootDir, "cmd", "server"))) {
    return [{ id: "go-server", command: "go run ./cmd/server", autoStart: false }];
  }
  if (await pathExists(path.join(rootDir, "cmd", "api"))) {
    return [{ id: "go-server", command: "go run ./cmd/api", autoStart: false }];
  }

  return [{ id: "go-app", command: "go run .", autoStart: false }];
}

function detectComposeServices(rootDir: string): RepoServiceConfig[] {
  const composePath = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"]
    .map((fileName) => path.join(rootDir, fileName))
    .find((candidate) => existsSync(candidate));

  if (!composePath) {
    return [];
  }

  const composeText = readFileSync(composePath, "utf8").toLowerCase();
  const services: RepoServiceConfig[] = [];

  if (composeText.includes("postgres")) {
    services.push({ id: "db", command: "docker compose up postgres", port: 5432, autoStart: false });
  }
  if (composeText.includes("redis")) {
    services.push({ id: "redis", command: "docker compose up redis", port: 6379, autoStart: false });
  }
  if (composeText.includes("mysql")) {
    services.push({ id: "mysql", command: "docker compose up mysql", port: 3306, autoStart: false });
  }

  return services;
}

export function resolveRepoRoot(startDir: string): string {
  return findGitRoot(startDir);
}

export async function discoverRepoConfig(startDir: string): Promise<DiscoveredRepoConfig | null> {
  const repoRoot = findGitRoot(startDir);
  let current = path.resolve(startDir);

  while (true) {
    const candidate = path.join(current, ".deeplatch", "config.json");
    if (existsSync(candidate)) {
      return {
        path: candidate,
        rootDir: current,
        config: JSON.parse(readFileSync(candidate, "utf8")) as DeepLatchRepoConfig,
      };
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

  return null;
}

export async function detectProjectBlueprint(startDir: string): Promise<ProjectDetection> {
  const rootDir = resolveRepoRoot(startDir);
  const packageJsonPath = path.join(rootDir, "package.json");
  const cargoTomlPath = path.join(rootDir, "Cargo.toml");
  const requirementsPath = path.join(rootDir, "requirements.txt");
  const goModPath = path.join(rootDir, "go.mod");
  const composePaths = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"];

  const projectTypes: DetectedProjectType[] = [];
  if (existsSync(packageJsonPath)) projectTypes.push("node");
  if (existsSync(cargoTomlPath)) projectTypes.push("rust");
  if (existsSync(requirementsPath)) projectTypes.push("python");
  if (existsSync(goModPath)) projectTypes.push("go");
  if (composePaths.some((name) => existsSync(path.join(rootDir, name)))) projectTypes.push("docker-compose");

  const services = dedupeServices([
    ...detectNodeServices(rootDir),
    ...detectRustServices(rootDir),
    ...(await detectPythonServices(rootDir)),
    ...(await detectGoServices(rootDir)),
    ...detectComposeServices(rootDir),
  ]);

  return {
    rootDir,
    projectTypes,
    services,
  };
}

export async function buildStarterRepoConfig(rootDir: string): Promise<DeepLatchRepoConfig> {
  const detection = await detectProjectBlueprint(rootDir);
  return {
    services: detection.services,
    retention: "48h",
    maxDiskMB: 200,
  };
}

export async function writeStarterRepoConfig(rootDir: string, starter?: DeepLatchRepoConfig): Promise<string> {
  const targetRoot = resolveRepoRoot(rootDir);
  const configDir = path.join(targetRoot, ".deeplatch");
  const configPath = path.join(configDir, "config.json");
  const config = starter ?? await buildStarterRepoConfig(targetRoot);
  await mkdir(configDir, { recursive: true });
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return configPath;
}
