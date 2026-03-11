import { describe, expect, it } from "vitest";
import { parseSlashCommand } from "../../src/cli/repl/CommandRegistry.js";

describe("REPL memory commands", () => {
  it("parses memory show, apply, and init commands", () => {
    expect(parseSlashCommand("/memory build-1", {})).toMatchObject({ type: "memory", action: "show", id: "build-1" });
    expect(parseSlashCommand("/memory apply build-1", {})).toMatchObject({ type: "memory", action: "apply", id: "build-1" });
    expect(parseSlashCommand("/memory init", {})).toMatchObject({ type: "memory", action: "init" });
  });
});
