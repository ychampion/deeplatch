import { describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("published package surface", () => {
  it("exports the public SDK entrypoint from the built artifact", async () => {
    const moduleUrl = pathToFileURL(path.join(ROOT_DIR, "dist", "index.js")).href;
    const mod = (await import(moduleUrl)) as {
      DeepLatchClient?: unknown;
      IPC_METHODS?: unknown;
      DEEPLATCH_VERSION?: string;
    };

    expect(typeof mod.DeepLatchClient).toBe("function");
    expect(typeof mod.IPC_METHODS).toBe("object");
    expect(mod.DEEPLATCH_VERSION).toBe("0.1.0");
  });
});
