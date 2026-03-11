import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildStarterRepoConfig, detectProjectBlueprint, discoverRepoConfig, writeStarterRepoConfig } from "../../src/cli/repl/repo-config.js";

describe("repo config", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-repo-config-"));
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("discovers .deeplatch/config.json by walking up to the repo root", async () => {
    await mkdir(path.join(tempDir, ".git"));
    await mkdir(path.join(tempDir, ".deeplatch"));
    await mkdir(path.join(tempDir, "packages", "app"), { recursive: true });
    await writeFile(
      path.join(tempDir, ".deeplatch", "config.json"),
      JSON.stringify({ services: [{ id: "dev-server", command: "npm run dev", port: 8111 }] }, null, 2),
      "utf8",
    );

    const discovered = await discoverRepoConfig(path.join(tempDir, "packages", "app"));
    expect(discovered?.config.services[0]?.id).toBe("dev-server");
    expect(discovered?.path).toBe(path.join(tempDir, ".deeplatch", "config.json"));
  });

  it("builds a starter config from package scripts and docker compose hints", async () => {
    await writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify({ packageManager: "bun@1.3.5", scripts: { dev: "vite", test: "vitest", build: "tsup" } }, null, 2),
      "utf8",
    );
    await writeFile(path.join(tempDir, "bun.lock"), "# bun lockfile", "utf8");
    await writeFile(path.join(tempDir, "docker-compose.yml"), "services:\n  postgres:\n    image: postgres:16\n", "utf8");

    const starter = await buildStarterRepoConfig(tempDir);
    const serviceIds = starter.services.map((service) => service.id);

    expect(serviceIds).toContain("dev-server");
    expect(serviceIds).toContain("db");
    expect(starter.services.find((service) => service.id === "dev-server")?.port).toBe(8111);
    expect(starter.services.find((service) => service.id === "dev-server")?.command).toBe("bun run dev");
  });

  it("detects project types from node, rust, python, and go files", async () => {
    await mkdir(path.join(tempDir, ".git"));
    await writeFile(path.join(tempDir, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }, null, 2), "utf8");
    await writeFile(path.join(tempDir, "Cargo.toml"), "[package]\nname='app'\n[dependencies]\naxum='0.7'\n", "utf8");
    await writeFile(path.join(tempDir, "requirements.txt"), "fastapi\nuvicorn\n", "utf8");
    await writeFile(path.join(tempDir, "main.py"), "app = object()\n", "utf8");
    await writeFile(path.join(tempDir, "go.mod"), "module example.com/app\n", "utf8");

    const detected = await detectProjectBlueprint(tempDir);

    expect(detected.projectTypes).toEqual(expect.arrayContaining(["node", "rust", "python", "go"]));
    expect(detected.services.map((service) => service.id)).toEqual(expect.arrayContaining(["dev-server", "rust-app", "python-api", "go-app"]));
  });

  it("writes starter config at the repo root even when invoked from a nested directory", async () => {
    await mkdir(path.join(tempDir, ".git"));
    await mkdir(path.join(tempDir, "apps", "web"), { recursive: true });
    await writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify({ scripts: { dev: "vite" } }, null, 2),
      "utf8",
    );

    const configPath = await writeStarterRepoConfig(path.join(tempDir, "apps", "web"));
    const config = JSON.parse(await readFile(configPath, "utf8")) as { services: Array<{ id: string }> };

    expect(configPath).toBe(path.join(tempDir, ".deeplatch", "config.json"));
    expect(config.services.map((service) => service.id)).toContain("dev-server");
  });
});
