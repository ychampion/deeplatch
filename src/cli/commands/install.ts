import type { Command } from "commander";
import { installCommonMcpRegistrations, type InstallTarget } from "../install-config.js";
import { registerAsyncAction } from "./common.js";

export function registerInstallCommand(program: Command): void {
  const command = program
    .command("install")
    .description("Register DeepLatch as an MCP server for common local client configs")
    .option("--target <target>", "install target: all, generic, claude-desktop", "all");

  registerAsyncAction(command, async (options: { target?: string }) => {
    const normalizedTarget = (options.target ?? "all").toLowerCase();
    const targets: InstallTarget[] = normalizedTarget === "all"
      ? ["generic", "claude-desktop"]
      : normalizedTarget === "generic"
        ? ["generic"]
        : normalizedTarget === "claude-desktop"
          ? ["claude-desktop"]
          : (() => {
              throw new Error("--target must be one of: all, generic, claude-desktop");
            })();

    const results = await installCommonMcpRegistrations({ targets });
    const lines = ["DeepLatch MCP registration complete."];

    for (const result of results) {
      lines.push(`- ${result.target}: ${result.alreadyInstalled ? "already installed" : result.created ? "created" : "updated"} ${result.configPath}`);
      if (result.backupPath) {
        lines.push(`  backup: ${result.backupPath}`);
      }
    }

    lines.push("- Server: deeplatch -> deeplatch mcp");
    process.stdout.write(`${lines.join("\n")}\n`);
  });
}
