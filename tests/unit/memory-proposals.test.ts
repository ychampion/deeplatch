import { describe, expect, it } from "vitest";
import type { Session, SessionResource } from "../../src/shared/types.js";
import { generateMemoryProposals } from "../../src/daemon/memory-proposals.js";

function baseSession(overrides: Partial<Session> = {}): Session {
  return {
    id: "session-1",
    command: "npm run build",
    status: "exited",
    exitCode: 0,
    startedAt: "2026-03-07T00:00:00.000Z",
    endedAt: "2026-03-07T00:00:05.000Z",
    tags: {},
    metadata: {},
    backendType: "local-pty",
    failureReason: "none",
    noOutputTimeoutMs: 0,
    ...overrides,
  };
}

describe("generateMemoryProposals", () => {
  it("proposes service ports, repeated successful commands, and verified commands", () => {
    const session = baseSession({
      id: "build-1",
      command: "npm run build",
      contractStatus: "verified",
      contractResults: [
        {
          check: "pattern_matched",
          ok: true,
          expected: "compiled successfully",
          actual: "compiled successfully",
        },
      ],
    });

    const allSessions: Session[] = [
      session,
      baseSession({ id: "build-2", command: "npm run build" }),
      baseSession({ id: "test-1", command: "npm test", exitCode: 1, failureReason: "exit_code_nonzero" }),
    ];

    const resources: SessionResource[] = [
      {
        port: 8111,
        pid: 1234,
        sessionId: "build-1",
        command: "npm run build",
        detectedAt: "2026-03-07T00:00:01.000Z",
        status: "open",
      },
    ];

    const proposals = generateMemoryProposals({ session, allSessions, resources });
    const suggestions = proposals.map((proposal) => proposal.suggestion);

    expect(suggestions).toContain("Service runs on port 8111");
    expect(suggestions).toContain("Successful command: npm run build");
    expect(suggestions).toContain("Verified command: npm run build");
    expect(proposals.every((proposal) => proposal.confidence === "high" || proposal.confidence === "medium")).toBe(true);
  });

  it("returns an empty list when no durable learning signals exist", () => {
    const session = baseSession({
      id: "lint-1",
      command: "npm run lint",
      exitCode: 1,
      failureReason: "exit_code_nonzero",
      contractStatus: "failed",
    });

    const proposals = generateMemoryProposals({
      session,
      allSessions: [session],
      resources: [],
    });

    expect(proposals).toEqual([]);
  });
});
