import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type InstallTarget = "generic" | "claude-desktop";

export interface InstallMcpRegistrationResult {
  target: InstallTarget;
  configPath: string;
  backupPath?: string;
  created: boolean;
  alreadyInstalled: boolean;
}

interface InstallPathOptions {
  commandName?: string;
  target: InstallTarget;
}

export interface InstallCommonOptions {
  commandName?: string;
  homeDir?: string;
  appDataDir?: string;
  platform?: NodeJS.Platform;
  targets?: Array<InstallTarget>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function resolveGlobalMcpConfigPath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".mcp.json");
}

export function resolveClaudeDesktopConfigPath(options: {
  homeDir?: string;
  appDataDir?: string;
  platform?: NodeJS.Platform;
} = {}): string {
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;

  if (platform === "win32") {
    const appDataDir = options.appDataDir ?? process.env.APPDATA ?? path.join(homeDir, "AppData", "Roaming");
    return path.join(appDataDir, "Claude", "claude_desktop_config.json");
  }

  if (platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  }

  const xdgConfigHome = options.appDataDir ?? process.env.XDG_CONFIG_HOME ?? path.join(homeDir, ".config");
  return path.join(xdgConfigHome, "Claude", "claude_desktop_config.json");
}

async function installMcpRegistrationAtPath(
  configPath: string,
  options: InstallPathOptions,
): Promise<InstallMcpRegistrationResult> {
  const commandName = options.commandName ?? "deeplatch";
  const desired = {
    command: commandName,
    args: ["mcp"],
  };

  let config: Record<string, unknown> = {};
  let backupPath: string | undefined;
  const hadFile = existsSync(configPath);

  if (hadFile) {
    const raw = readFileSync(configPath, "utf8").trim();
    if (raw.length > 0) {
      const parsed = JSON.parse(raw) as unknown;
      if (!isRecord(parsed)) {
        throw new Error(`${configPath} must contain a JSON object`);
      }
      config = parsed;
    }
  }

  const currentServers = isRecord(config.mcpServers) ? { ...config.mcpServers } : {};
  const existingEntry = currentServers.deeplatch;
  if (
    isRecord(existingEntry)
    && existingEntry.command === desired.command
    && Array.isArray(existingEntry.args)
    && existingEntry.args.length === desired.args.length
    && existingEntry.args.every((value, index) => value === desired.args[index])
  ) {
    return {
      target: options.target,
      configPath,
      created: !hadFile,
      alreadyInstalled: true,
    };
  }

  if (hadFile) {
    backupPath = `${configPath}.bak-${Date.now()}`;
    await mkdir(path.dirname(configPath), { recursive: true });
    await copyFile(configPath, backupPath);
  } else {
    await mkdir(path.dirname(configPath), { recursive: true });
  }

  const nextConfig = {
    ...config,
    mcpServers: {
      ...currentServers,
      deeplatch: desired,
    },
  };

  await writeFile(configPath, `${JSON.stringify(nextConfig, null, 2)}\n`, "utf8");
  return {
    target: options.target,
    configPath,
    backupPath,
    created: !hadFile,
    alreadyInstalled: false,
  };
}

export async function installGlobalMcpRegistration(options: { homeDir?: string; commandName?: string } = {}): Promise<InstallMcpRegistrationResult> {
  return await installMcpRegistrationAtPath(resolveGlobalMcpConfigPath(options.homeDir), {
    commandName: options.commandName,
    target: "generic",
  });
}

export async function installCommonMcpRegistrations(options: InstallCommonOptions = {}): Promise<InstallMcpRegistrationResult[]> {
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const appDataDir = options.appDataDir;
  const targets = options.targets ?? ["generic", "claude-desktop"];
  const results: InstallMcpRegistrationResult[] = [];

  for (const target of targets) {
    if (target === "generic") {
      results.push(await installMcpRegistrationAtPath(resolveGlobalMcpConfigPath(homeDir), {
        commandName: options.commandName,
        target,
      }));
      continue;
    }

    if (target === "claude-desktop") {
      results.push(await installMcpRegistrationAtPath(resolveClaudeDesktopConfigPath({ homeDir, appDataDir, platform }), {
        commandName: options.commandName,
        target,
      }));
    }
  }

  return results;
}
