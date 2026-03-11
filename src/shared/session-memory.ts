import { existsSync, readFileSync } from "node:fs";
import type {
  ConventionSource,
  ConventionUpdateRecord,
  MemoryProposal,
  Session,
  SessionConventions,
  SessionMemoryProposals,
} from "./types.js";

const MEMORY_SYNC_KEY = "__deeplatch_memory_sync";

interface SessionMemorySyncState {
  conventions?: string;
  discoveredConventions?: ConventionSource[];
  conventionUpdates?: ConventionUpdateRecord[];
  conventionsAcknowledgedSequence?: number;
  memoryProposals?: MemoryProposal[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeConventionSources(value: unknown): ConventionSource[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter(isRecord)
    .flatMap((entry) => {
      const source = typeof entry.source === "string" ? entry.source : undefined;
      const content = typeof entry.content === "string" ? entry.content : undefined;
      const absolutePath = typeof entry.absolutePath === "string" ? entry.absolutePath : undefined;
      if (!source || content === undefined) {
        return [];
      }

      return [{ source, content, ...(absolutePath ? { absolutePath } : {}) } satisfies ConventionSource];
    });
}

function normalizeConventionUpdates(value: unknown): ConventionUpdateRecord[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter(isRecord)
    .flatMap((entry) => {
      if (
        entry.type !== "convention_updated"
        || typeof entry.source !== "string"
        || typeof entry.sequence !== "number"
        || typeof entry.message !== "string"
        || typeof entry.timestamp !== "string"
      ) {
        return [];
      }

      return [entry as ConventionUpdateRecord];
    });
}

function normalizeMemoryProposals(value: unknown): MemoryProposal[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter(isRecord)
    .flatMap((entry) => {
      if (
        typeof entry.suggestion !== "string"
        || typeof entry.source !== "string"
        || (entry.confidence !== "high" && entry.confidence !== "medium")
      ) {
        return [];
      }

      return [entry as MemoryProposal];
    });
}

export function getMemorySyncState(metadata: Record<string, unknown>): SessionMemorySyncState {
  const raw = metadata[MEMORY_SYNC_KEY];
  if (!isRecord(raw)) {
    return {};
  }

  return {
    conventions: typeof raw.conventions === "string" ? raw.conventions : undefined,
    discoveredConventions: normalizeConventionSources(raw.discoveredConventions),
    conventionUpdates: normalizeConventionUpdates(raw.conventionUpdates),
    conventionsAcknowledgedSequence:
      typeof raw.conventionsAcknowledgedSequence === "number" ? raw.conventionsAcknowledgedSequence : undefined,
    memoryProposals: normalizeMemoryProposals(raw.memoryProposals),
  };
}

export function setMemorySyncState(
  metadata: Record<string, unknown>,
  patch: Partial<SessionMemorySyncState>,
): Record<string, unknown> {
  const current = getMemorySyncState(metadata);
  return {
    ...metadata,
    [MEMORY_SYNC_KEY]: {
      ...current,
      ...patch,
    },
  };
}

export function buildConventionMetadata(
  metadata: Record<string, unknown> | undefined,
  conventions: string,
  sources: ConventionSource[],
): Record<string, unknown> {
  return setMemorySyncState(metadata ?? {}, {
    conventions,
    discoveredConventions: sources,
    conventionUpdates: getMemorySyncState(metadata ?? {}).conventionUpdates ?? [],
    conventionsAcknowledgedSequence: getMemorySyncState(metadata ?? {}).conventionsAcknowledgedSequence ?? 0,
    memoryProposals: getMemorySyncState(metadata ?? {}).memoryProposals ?? [],
  });
}

export function refreshConventionMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const current = getMemorySyncState(metadata);
  const sourcePaths = (current.discoveredConventions ?? []).filter((source) => typeof source.absolutePath === "string" && source.absolutePath.length > 0);
  if (sourcePaths.length === 0) {
    return metadata;
  }

  const refreshedSources = sourcePaths.flatMap((source) => {
    if (!source.absolutePath || !existsSync(source.absolutePath)) {
      return [];
    }

    return [{
      source: source.source,
      content: readFileSync(source.absolutePath, "utf8"),
      absolutePath: source.absolutePath,
    } satisfies ConventionSource];
  });

  return buildConventionMetadata(metadata, refreshedSources.map((source) => source.content.trim()).filter(Boolean).join("\n\n"), refreshedSources);
}

export function appendConventionUpdate(
  metadata: Record<string, unknown>,
  update: ConventionUpdateRecord,
): Record<string, unknown> {
  const current = getMemorySyncState(metadata);
  const updates = [...(current.conventionUpdates ?? []), update].slice(-50);
  return setMemorySyncState(metadata, { conventionUpdates: updates });
}

export function acknowledgeConventionUpdates(
  metadata: Record<string, unknown>,
  sequence: number,
): Record<string, unknown> {
  return setMemorySyncState(metadata, { conventionsAcknowledgedSequence: sequence });
}

export function setMemoryProposals(
  metadata: Record<string, unknown>,
  proposals: MemoryProposal[],
): Record<string, unknown> {
  return setMemorySyncState(metadata, { memoryProposals: proposals });
}

export function getSessionConventions(session: Session): SessionConventions {
  const state = getMemorySyncState(session.metadata);
  return {
    sessionId: session.id,
    conventions: state.conventions ?? "",
    sources: (state.discoveredConventions ?? []).map((source) => ({
      source: source.source,
      content: source.content,
      ...(source.absolutePath ? { absolutePath: source.absolutePath } : {}),
    })),
  };
}

export function getSessionMemoryProposals(session: Session): SessionMemoryProposals {
  const state = getMemorySyncState(session.metadata);
  return {
    sessionId: session.id,
    proposals: [...(state.memoryProposals ?? [])],
  };
}

export function getPendingConventionUpdate(session: Session): ConventionUpdateRecord | null {
  const state = getMemorySyncState(session.metadata);
  const acknowledged = state.conventionsAcknowledgedSequence ?? 0;
  const updates = (state.conventionUpdates ?? []).filter((update) => update.sequence > acknowledged);
  return updates.length > 0 ? updates[updates.length - 1]! : null;
}
