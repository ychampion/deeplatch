import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installCommonMcpRegistrations,
  installGlobalMcpRegistration,
  resolveClaudeDesktopConfigPath,
  resolveGlobalMcpConfigPath,
} from "../../src/cli/install-config.js";

describe("installGlobalMcpRegistration", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-install-"));
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("creates ~/.mcp.json when missing", async () => {
    const result = await installGlobalMcpRegistration({ homeDir: tempDir });
    const configPath = resolveGlobalMcpConfigPath(tempDir);
    const config = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, { command: string; args: string[] }> };

    expect(result.created).toBe(true);
    expect(result.alreadyInstalled).toBe(false);
    expect(config.mcpServers.deeplatch).toEqual({ command: "deeplatch", args: ["mcp"] });
  });

  it("backs up and updates an existing config", async () => {
    const configPath = resolveGlobalMcpConfigPath(tempDir);
    await writeFile(configPath, JSON.stringify({ mcpServers: { other: { command: "other", args: [] } } }, null, 2), "utf8");

    const result = await installGlobalMcpRegistration({ homeDir: tempDir });
    const config = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, { command: string; args: string[] }> };

    expect(result.created).toBe(false);
    expect(result.backupPath).toBeTruthy();
    expect(config.mcpServers.other).toEqual({ command: "other", args: [] });
    expect(config.mcpServers.deeplatch).toEqual({ command: "deeplatch", args: ["mcp"] });
  });

  it("installs into the Claude Desktop config path on Windows", async () => {
    const appDataDir = path.join(tempDir, "AppData", "Roaming");
    const configPath = resolveClaudeDesktopConfigPath({
      homeDir: tempDir,
      appDataDir,
      platform: "win32",
    });

    const [result] = await installCommonMcpRegistrations({
      homeDir: tempDir,
      appDataDir,
      platform: "win32",
      targets: ["claude-desktop"],
    });
    const config = JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, { command: string; args: string[] }> };

    expect(result.target).toBe("claude-desktop");
    expect(result.configPath).toBe(configPath);
    expect(config.mcpServers.deeplatch).toEqual({ command: "deeplatch", args: ["mcp"] });
  });

  it("installs into both common targets when requested", async () => {
    const appDataDir = path.join(tempDir, "AppData", "Roaming");
    const results = await installCommonMcpRegistrations({
      homeDir: tempDir,
      appDataDir,
      platform: "win32",
      targets: ["generic", "claude-desktop"],
    });

    expect(results).toHaveLength(2);
    expect(results.map((result) => result.target)).toEqual(["generic", "claude-desktop"]);

    const genericConfig = JSON.parse(await readFile(resolveGlobalMcpConfigPath(tempDir), "utf8")) as { mcpServers: Record<string, { command: string; args: string[] }> };
    const claudeConfig = JSON.parse(
      await readFile(
        resolveClaudeDesktopConfigPath({
          homeDir: tempDir,
          appDataDir,
          platform: "win32",
        }),
        "utf8",
      ),
    ) as { mcpServers: Record<string, { command: string; args: string[] }> };

    expect(genericConfig.mcpServers.deeplatch).toEqual({ command: "deeplatch", args: ["mcp"] });
    expect(claudeConfig.mcpServers.deeplatch).toEqual({ command: "deeplatch", args: ["mcp"] });
  });
});
