import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { getDataDir } from "../shared/ipc-transport.js";
import type { SessionResource, SessionStatus } from "../shared/types.js";

const execFileAsync = promisify(execFile);
const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_CACHE_TTL_MS = 5_000;
const WINDOWS_PROCESS_QUERY_TIMEOUT_MS = 10_000;
const WINDOWS_PROCESS_QUERY_MAX_BUFFER_BYTES = 8 * 1024 * 1024;

interface PortObservation {
  pid: number;
  port: number;
}

interface ProcessInfo {
  pid: number;
  parentPid: number;
  commandLine?: string;
}

interface TrackedSession {
  id: string;
  command: string;
  pid?: number;
  status: SessionStatus;
}

export interface PortDetector {
  listOpenPorts(): Promise<PortObservation[]>;
  refresh?(): void;
}

export interface PidTreeResolver {
  getPidTree(rootPid: number): Promise<Set<number>>;
  getProcessAncestry?(pid: number): Promise<ProcessInfo[]>;
  refresh?(): void;
}

export interface ResourceRegistryOptions {
  dataDir?: string;
  now?: () => number;
  autoStart?: boolean;
  pollIntervalMs?: number;
  portDetector?: PortDetector;
  pidTreeResolver?: PidTreeResolver;
}

export interface ResourcePollOptions {
  targetPort?: number;
  useAncestryFallback?: boolean;
  forceRefresh?: boolean;
}

class TimedCache<T> {
  private expiresAt = 0;
  private value?: T;
  private pending?: Promise<T>;

  public constructor(
    private readonly ttlMs: number,
    private readonly loader: () => Promise<T>,
  ) {}

  public async get(): Promise<T> {
    const now = Date.now();
    if (this.value !== undefined && now < this.expiresAt) {
      return this.value;
    }

    if (this.pending) {
      return this.pending;
    }

    this.pending = this.loader()
      .then((value) => {
        this.value = value;
        this.expiresAt = Date.now() + this.ttlMs;
        return value;
      })
      .finally(() => {
        this.pending = undefined;
      });

    return this.pending;
  }

  public clear(): void {
    this.expiresAt = 0;
    this.value = undefined;
    this.pending = undefined;
  }
}

class DefaultPortDetector implements PortDetector {
  private readonly windowsCache = new TimedCache(DEFAULT_CACHE_TTL_MS, async () => await this.loadWindowsPorts());
  private readonly unixCache = new TimedCache(DEFAULT_CACHE_TTL_MS, async () => await this.loadUnixPorts());

  public async listOpenPorts(): Promise<PortObservation[]> {
    if (process.platform === "win32") {
      return await this.windowsCache.get();
    }

    return await this.unixCache.get();
  }

  public refresh(): void {
    this.windowsCache.clear();
    this.unixCache.clear();
  }

  private async loadWindowsPorts(): Promise<PortObservation[]> {
    const { stdout } = await execFileAsync("netstat", ["-ano"]);
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^(TCP|UDP)\s+/i.test(line))
      .flatMap((line) => {
        const parts = line.split(/\s+/);
        const protocol = parts[0]?.toUpperCase();
        const localAddress = parts[1] ?? "";
        const state = protocol === "TCP" ? parts[3] : "LISTENING";
        const pidPart = protocol === "TCP" ? parts[4] : parts[3];
        const pid = Number(pidPart);
        const port = extractPort(localAddress);

        if (!port || !Number.isFinite(pid) || pid <= 0) {
          return [];
        }

        if (protocol === "TCP" && state?.toUpperCase() !== "LISTENING") {
          return [];
        }

        return [{ pid, port } satisfies PortObservation];
      });
  }

  private async loadUnixPorts(): Promise<PortObservation[]> {
    try {
      const { stdout } = await execFileAsync("ss", ["-ltnpH"]);
      return stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .flatMap((line) => {
          const port = extractPort(line.split(/\s+/)[3] ?? "");
          const pidMatch = line.match(/pid=(\d+)/);
          const pid = pidMatch ? Number(pidMatch[1]) : NaN;
          if (!port || !Number.isFinite(pid) || pid <= 0) {
            return [];
          }
          return [{ pid, port } satisfies PortObservation];
        });
    } catch {
      const { stdout } = await execFileAsync("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN"]);
      return stdout
        .split(/\r?\n/)
        .slice(1)
        .flatMap((line) => {
          const parts = line.trim().split(/\s+/);
          const pid = Number(parts[1]);
          const port = extractPort(parts[8] ?? "");
          if (!port || !Number.isFinite(pid) || pid <= 0) {
            return [];
          }
          return [{ pid, port } satisfies PortObservation];
        });
    }
  }
}

class DefaultPidTreeResolver implements PidTreeResolver {
  private readonly windowsCache = new TimedCache(DEFAULT_CACHE_TTL_MS, async () => await this.loadWindowsProcessTree());
  private readonly unixCache = new TimedCache(DEFAULT_CACHE_TTL_MS, async () => await this.loadUnixProcessTree());
  private readonly windowsProcessInfoCache = new Map<number, { expiresAt: number; value?: ProcessInfo; pending?: Promise<ProcessInfo | undefined> }>();

  public async getPidTree(rootPid: number): Promise<Set<number>> {
    const parentMap = process.platform === "win32" ? await this.windowsCache.get() : await this.unixCache.get();
    const all = new Set<number>([rootPid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [pid, parentPid] of parentMap.entries()) {
        if (all.has(parentPid) && !all.has(pid)) {
          all.add(pid);
          changed = true;
        }
      }
    }

    return all;
  }

  public async getProcessAncestry(pid: number): Promise<ProcessInfo[]> {
    if (process.platform !== "win32") {
      return [];
    }

    const ancestry: ProcessInfo[] = [];
    const visited = new Set<number>();
    let currentPid: number | undefined = pid;

    while (currentPid && currentPid > 0 && !visited.has(currentPid) && ancestry.length < 16) {
      visited.add(currentPid);
      const info = await this.getWindowsProcessInfo(currentPid);
      if (!info) {
        break;
      }

      ancestry.push(info);
      currentPid = info.parentPid;
    }

    return ancestry;
  }

  private async loadWindowsProcessTree(): Promise<Map<number, number>> {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Add-Type -AssemblyName System.Management; $searcher = New-Object System.Management.ManagementObjectSearcher('SELECT ProcessId, ParentProcessId FROM Win32_Process'); $items = $searcher.Get() | Select-Object ProcessId, ParentProcessId; $items | ConvertTo-Json -Compress",
      ],
      {
        timeout: WINDOWS_PROCESS_QUERY_TIMEOUT_MS,
        maxBuffer: WINDOWS_PROCESS_QUERY_MAX_BUFFER_BYTES,
      },
    );
    const raw = JSON.parse(stdout) as Array<{ ProcessId?: number; ParentProcessId?: number }> | { ProcessId?: number; ParentProcessId?: number };
    const entries = Array.isArray(raw) ? raw : [raw];
    return new Map(entries.flatMap((entry) => (
      Number.isFinite(entry.ProcessId) && Number.isFinite(entry.ParentProcessId)
        ? [[Number(entry.ProcessId), Number(entry.ParentProcessId)]]
        : []
    )));
  }

  private async loadUnixProcessTree(): Promise<Map<number, number>> {
    const { stdout } = await execFileAsync("ps", ["-e", "-o", "pid=,ppid="]);
    return new Map(
      stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .flatMap((line) => {
          const [pidRaw, parentRaw] = line.split(/\s+/);
          const pid = Number(pidRaw);
          const parentPid = Number(parentRaw);
          if (!Number.isFinite(pid) || !Number.isFinite(parentPid)) {
            return [];
          }
          return [[pid, parentPid]] as Array<[number, number]>;
        }),
    );
  }

  private async getWindowsProcessInfo(pid: number): Promise<ProcessInfo | undefined> {
    const cached = this.windowsProcessInfoCache.get(pid);
    const now = Date.now();
    if (cached?.value && now < cached.expiresAt) {
      return cached.value;
    }

    if (cached?.pending) {
      return await cached.pending;
    }

    const pending = execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `Add-Type -AssemblyName System.Management; $searcher = New-Object System.Management.ManagementObjectSearcher(\"SELECT ProcessId, ParentProcessId, CommandLine FROM Win32_Process WHERE ProcessId = ${pid}\"); $items = $searcher.Get() | Select-Object ProcessId, ParentProcessId, CommandLine; $items | ConvertTo-Json -Compress`,
      ],
      {
        timeout: WINDOWS_PROCESS_QUERY_TIMEOUT_MS,
        maxBuffer: WINDOWS_PROCESS_QUERY_MAX_BUFFER_BYTES,
      },
    )
      .then(({ stdout }) => {
        const raw = stdout.trim();
        if (raw.length === 0 || raw === "null") {
          return undefined;
        }

        const parsed = JSON.parse(raw) as { ProcessId?: number; ParentProcessId?: number; CommandLine?: string };
        if (!Number.isFinite(parsed.ProcessId) || !Number.isFinite(parsed.ParentProcessId)) {
          return undefined;
        }

        return {
          pid: Number(parsed.ProcessId),
          parentPid: Number(parsed.ParentProcessId),
          commandLine: typeof parsed.CommandLine === "string" ? parsed.CommandLine : undefined,
        } satisfies ProcessInfo;
      })
      .catch(() => undefined)
      .finally(() => {
        const next = this.windowsProcessInfoCache.get(pid);
        if (next) {
          delete next.pending;
        }
      });

    this.windowsProcessInfoCache.set(pid, {
      expiresAt: now + DEFAULT_CACHE_TTL_MS,
      pending,
    });

    const value = await pending;
    this.windowsProcessInfoCache.set(pid, {
      expiresAt: Date.now() + DEFAULT_CACHE_TTL_MS,
      value,
    });
    return value;
  }

  public refresh(): void {
    this.windowsCache.clear();
    this.unixCache.clear();
    this.windowsProcessInfoCache.clear();
  }

}

function normalizeCommandLine(value: string | undefined): string {
  if (!value) {
    return "";
  }

  return value
    .toLowerCase()
    .replace(/["'`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function commandLinesLikelyMatch(sessionCommand: string, ancestry: ProcessInfo[]): boolean {
  const normalizedSessionCommand = normalizeCommandLine(sessionCommand);
  if (normalizedSessionCommand.length === 0) {
    return false;
  }

  return ancestry.some((processInfo) => {
    const normalizedCommand = normalizeCommandLine(processInfo.commandLine);
    return normalizedCommand.includes(normalizedSessionCommand);
  });
}

function extractPort(value: string): number | undefined {
  const match = value.match(/:(\d+)(?:\s|$)/) ?? value.match(/\.(\d+)(?:\s|$)/);
  if (!match) {
    return undefined;
  }

  const port = Number(match[1]);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined;
}

function resourceKey(sessionId: string, port: number): string {
  return `${sessionId}:${port}`;
}

export class ResourceRegistry {
  private readonly dataDir: string;
  private readonly now: () => number;
  private readonly portDetector: PortDetector;
  private readonly pidTreeResolver: PidTreeResolver;
  private readonly trackedSessions = new Map<string, TrackedSession>();
  private readonly resources = new Map<string, SessionResource>();
  private pollInterval?: NodeJS.Timeout;
  private readonly filePath: string;

  public constructor(options: ResourceRegistryOptions = {}) {
    this.dataDir = options.dataDir ?? getDataDir();
    this.now = options.now ?? Date.now;
    this.portDetector = options.portDetector ?? new DefaultPortDetector();
    this.pidTreeResolver = options.pidTreeResolver ?? new DefaultPidTreeResolver();
    this.filePath = path.join(this.dataDir, "resources.json");
    this.loadPersistedResources();

    if (options.autoStart ?? true) {
      this.startPolling(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    }
  }

  public trackSession(session: { id: string; command: string; pid?: number; status: SessionStatus }): void {
    if (session.status !== "running" || !session.pid) {
      this.trackedSessions.delete(session.id);
      return;
    }

    this.trackedSessions.set(session.id, {
      id: session.id,
      command: session.command,
      pid: session.pid,
      status: session.status,
    });
  }

  public markSessionEnded(sessionId: string, closedAt = new Date(this.now()).toISOString()): void {
    this.trackedSessions.delete(sessionId);
    let changed = false;
    for (const resource of this.resources.values()) {
      if (resource.sessionId !== sessionId || resource.status === "closed") {
        continue;
      }
      resource.status = "closed";
      resource.closedAt = closedAt;
      changed = true;
    }

    if (changed) {
      this.persist();
    }
  }

  public getResources(): SessionResource[] {
    return [...this.resources.values()].sort((left, right) => left.port - right.port || left.sessionId.localeCompare(right.sessionId));
  }

  public getResourcesForSession(sessionId: string, options: { includeClosed?: boolean } = {}): SessionResource[] {
    return this.getResources().filter((resource) => resource.sessionId === sessionId && (options.includeClosed || resource.status === "open"));
  }

  public findResource(port: number, options: { includeClosed?: boolean } = {}): SessionResource | null {
    return this.getResources().find((resource) => resource.port === port && (options.includeClosed || resource.status === "open")) ?? null;
  }

  public async pollNow(options: ResourcePollOptions = {}): Promise<void> {
    if (this.trackedSessions.size === 0) {
      return;
    }

    const targetPort = options.targetPort;
    const useAncestryFallback = options.useAncestryFallback ?? false;
    if (options.forceRefresh) {
      this.portDetector.refresh?.();
      this.pidTreeResolver.refresh?.();
    }
    const observedKeys = new Set<string>();
    const [allObservations, pidTrees] = await Promise.all([
      this.portDetector.listOpenPorts(),
      Promise.all([...this.trackedSessions.values()].map(async (session) => [session.id, await this.pidTreeResolver.getPidTree(session.pid!)] as const)),
    ]);
    const observations = targetPort === undefined
      ? allObservations
      : allObservations.filter((observation) => observation.port === targetPort);
    const pidTreeBySession = new Map(pidTrees);
    const ancestryCache = new Map<number, ProcessInfo[]>();
    const nowIso = new Date(this.now()).toISOString();
    let changed = false;

    for (const session of this.trackedSessions.values()) {
      const pidTree = pidTreeBySession.get(session.id) ?? new Set<number>();
      for (const observation of observations) {
        let ownsObservation = pidTree.has(observation.pid);

        if (!ownsObservation && useAncestryFallback && process.platform === "win32" && typeof this.pidTreeResolver.getProcessAncestry === "function") {
          const ancestry = ancestryCache.get(observation.pid) ?? await this.pidTreeResolver.getProcessAncestry(observation.pid);
          ancestryCache.set(observation.pid, ancestry);
          ownsObservation = ancestry.some((processInfo) => processInfo.pid === session.pid) || commandLinesLikelyMatch(session.command, ancestry);
        }

        if (!ownsObservation) {
          continue;
        }

        const key = resourceKey(session.id, observation.port);
        observedKeys.add(key);
        const existing = this.resources.get(key);
        if (!existing) {
          this.resources.set(key, {
            port: observation.port,
            pid: observation.pid,
            sessionId: session.id,
            command: session.command,
            detectedAt: nowIso,
            status: "open",
          });
          changed = true;
          continue;
        }

        if (existing.status !== "open" || existing.pid !== observation.pid || existing.command !== session.command) {
          existing.status = "open";
          existing.closedAt = undefined;
          existing.pid = observation.pid;
          existing.command = session.command;
          changed = true;
        }
      }
    }

    for (const resource of this.resources.values()) {
      if (resource.status !== "open") {
        continue;
      }
      if (targetPort !== undefined && resource.port !== targetPort) {
        continue;
      }
      if (this.trackedSessions.has(resource.sessionId) && !observedKeys.has(resourceKey(resource.sessionId, resource.port))) {
        resource.status = "closed";
        resource.closedAt = nowIso;
        changed = true;
      }
    }

    if (changed) {
      this.persist();
    }
  }

  public dispose(): void {
    if (!this.pollInterval) {
      return;
    }

    clearInterval(this.pollInterval);
    this.pollInterval = undefined;
  }

  private startPolling(intervalMs: number): void {
    if (this.pollInterval) {
      return;
    }

    this.pollInterval = setInterval(() => {
      void this.pollNow().catch(() => {
        // Best-effort polling.
      });
    }, intervalMs);
    this.pollInterval.unref?.();
  }

  private loadPersistedResources(): void {
    if (!existsSync(this.filePath)) {
      return;
    }

    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as SessionResource[];
      for (const resource of raw) {
        this.resources.set(resourceKey(resource.sessionId, resource.port), { ...resource });
      }
    } catch {
      // Ignore malformed persisted state.
    }
  }

  private persist(): void {
    mkdirSync(this.dataDir, { recursive: true });
    writeFileSync(this.filePath, `${JSON.stringify(this.getResources(), null, 2)}\n`, "utf8");
  }
}
