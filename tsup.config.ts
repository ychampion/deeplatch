import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/daemon/index.ts", "src/mcp/index.ts", "src/mcp/websocket.ts", "src/cli/index.ts"],
  format: ["esm"],
  target: "node22",
  splitting: false,
  sourcemap: true,
  clean: true,
  dts: true,
  external: ["node-pty", "ink", "react", "ink-gradient", "ink-big-text"],
});