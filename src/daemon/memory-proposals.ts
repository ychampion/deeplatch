import type { MemoryProposal, Session, SessionResource } from "../shared/types.js";

export interface MemoryProposalOptions {
  session: Session;
  resources: SessionResource[];
  allSessions?: Session[];
  successfulCommandCount?: number;
}

function pushUnique(target: MemoryProposal[], seen: Set<string>, proposal: MemoryProposal): void {
  if (seen.has(proposal.suggestion)) {
    return;
  }
  seen.add(proposal.suggestion);
  target.push(proposal);
}

export function generateMemoryProposals(options: MemoryProposalOptions): MemoryProposal[] {
  const { session, resources, allSessions, successfulCommandCount } = options;
  const proposals: MemoryProposal[] = [];
  const seen = new Set<string>();

  for (const resource of resources.filter((entry) => entry.sessionId === session.id)) {
    pushUnique(proposals, seen, {
      suggestion: `Service runs on port ${resource.port}`,
      source: `resource-registry:${resource.port}`,
      confidence: "high",
    });
  }

  const successCount = successfulCommandCount ?? (allSessions ?? []).filter((entry) => entry.command === session.command && entry.exitCode === 0 && entry.failureReason === "none").length;
  if (session.exitCode === 0 && session.failureReason === "none" && successCount >= 2) {
    pushUnique(proposals, seen, {
      suggestion: `Successful command: ${session.command}`,
      source: `session-command:${session.command}`,
      confidence: "medium",
    });
  }

  if (session.contractStatus === "verified" || (session.contractResults ?? []).some((result) => result.ok)) {
    pushUnique(proposals, seen, {
      suggestion: `Verified command: ${session.command}`,
      source: `contract:${session.command}`,
      confidence: "high",
    });
  }

  return proposals;
}
