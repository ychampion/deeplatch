import { describe, expect, it } from "vitest";
import { parseSlashCommand } from "../../src/cli/repl/CommandRegistry.js";

describe("parseSlashCommand", () => {
  it("uses the active context when stop/input omit an id", () => {
    expect(parseSlashCommand("/stop", { activeSessionId: "build-1" })).toMatchObject({ type: "stop", id: "build-1" });
    expect(parseSlashCommand("/input hello world", { activeSessionId: "build-1" })).toMatchObject({
      type: "input",
      id: "build-1",
      text: "hello world",
    });
  });

  it("parses daemon, list, wait, start, and test commands", () => {
    expect(parseSlashCommand("/daemon start", {})).toMatchObject({ type: "daemon", action: "start" });
    expect(parseSlashCommand("/list --running", {})).toMatchObject({ type: "list", runningOnly: true });
    expect(parseSlashCommand("/wait build-1 DONE", {})).toMatchObject({ type: "wait", id: "build-1", pattern: "DONE" });
    expect(parseSlashCommand("/start npm run build --id build-1", {})).toMatchObject({
      type: "start",
      id: "build-1",
      command: "npm run build",
    });
    expect(parseSlashCommand("/test", {})).toMatchObject({ type: "test" });
  });

  it("parses verification, resource, context, and lease commands", () => {
    expect(parseSlashCommand('/start npm run build --id build-1 --verify-exit 0 --verify-file dist/index.js --verify-pattern "compiled successfully" --stall-threshold-ms 90000', {})).toMatchObject({
      type: "start",
      id: "build-1",
      contract: {
        exit_code: 0,
        file_exists: ["dist/index.js"],
        pattern_matched: "compiled successfully",
      },
      stallThresholdMs: 90_000,
    });
    expect(parseSlashCommand("/resources", {})).toMatchObject({ type: "resources" });
    expect(parseSlashCommand("/resources 8111", {})).toMatchObject({ type: "resources", port: 8111 });
    expect(parseSlashCommand("/context build-1", {})).toMatchObject({ type: "context", id: "build-1" });
    expect(parseSlashCommand("/lease build-1", {})).toMatchObject({ type: "lease", id: "build-1" });
    expect(parseSlashCommand("/observe build-1", {})).toMatchObject({ type: "observe", id: "build-1" });
  });

  it("parses summary and chained start commands", () => {
    expect(parseSlashCommand("/summary build-1", {})).toMatchObject({ type: "summary", id: "build-1" });
    expect(parseSlashCommand('/start npm install --id install --then "npm run build" --then-id build', {})).toMatchObject({
      type: "start",
      id: "install",
      command: "npm install",
      chain: {
        onSuccess: {
          id: "build",
          command: "npm run build",
        },
      },
    });
  });

  it("parses memory commands", () => {
    expect(parseSlashCommand("/memory build-1", {})).toMatchObject({ type: "memory", id: "build-1" });
    expect(parseSlashCommand("/memory apply build-1", {})).toMatchObject({ type: "memory", action: "apply", id: "build-1" });
    expect(parseSlashCommand("/memory init", {})).toMatchObject({ type: "memory", action: "init" });
  });
});
