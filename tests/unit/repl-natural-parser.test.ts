import { describe, expect, it } from "vitest";
import { parseNaturalInput } from "../../src/cli/repl/NaturalParser.js";

describe("parseNaturalInput", () => {
  it("maps common shorthand to slash commands", () => {
    expect(parseNaturalInput("start npm run build")).toBe("/start npm run build");
    expect(parseNaturalInput("logs build-1")).toBe("/logs build-1");
    expect(parseNaturalInput("summary build-1")).toBe("/summary build-1");
    expect(parseNaturalInput("stop build-1")).toBe("/stop build-1");
    expect(parseNaturalInput("kill build-1")).toBe("/kill build-1");
    expect(parseNaturalInput("wait for build-1 DONE")).toBe("/wait build-1 DONE");
  });

  it("recognizes running-status questions", () => {
    expect(parseNaturalInput("what's running")).toBe("/list --running");
    expect(parseNaturalInput("list")).toBe("/list");
  });

  it("returns undefined for unknown free-form input", () => {
    expect(parseNaturalInput("tell me about my sessions")).toBeUndefined();
  });
});
