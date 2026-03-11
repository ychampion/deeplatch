import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventLog } from "../../src/daemon/event-log.js";

describe("EventLog rotation", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "deeplatch-event-log-"));
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("rotates events.jsonl when the file exceeds the configured byte limit", async () => {
    const log = new EventLog("rotate-me", tempDir, { maxFileBytes: 120 });

    await log.append({
      type: "stdout",
      sessionId: "rotate-me",
      timestamp: new Date().toISOString(),
      data: "A".repeat(100),
      sequence: 1,
    });

    await log.append({
      type: "stdout",
      sessionId: "rotate-me",
      timestamp: new Date().toISOString(),
      data: "B".repeat(100),
      sequence: 2,
    });

    const sessionDir = path.join(tempDir, "sessions", "rotate-me");
    const currentPath = path.join(sessionDir, "events.jsonl");
    const rotatedPath = path.join(sessionDir, "events.1.jsonl");

    expect(existsSync(rotatedPath)).toBe(true);
    expect(readFileSync(rotatedPath, "utf8")).toContain("\"sequence\":1");
    expect(readFileSync(currentPath, "utf8")).toContain("\"sequence\":2");
  });
});
