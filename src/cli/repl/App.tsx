import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useApp, useInput, useStdout } from "ink";
import { DeepLatchClient } from "../../api/client.js";
import { BUFFER_SIZE, MAX_EVENT_LOG_BYTES, SESSION_RETENTION_MS } from "../../shared/constants.js";
import { getDataDir } from "../../shared/ipc-transport.js";
import type { Session, SessionEvent, WaitForResult } from "../../shared/types.js";
import { DEEPLATCH_VERSION } from "../../shared/version.js";
import { appendHistory, loadHistory } from "./HistoryStore.js";
import { HELP_LINES, parseSlashCommand, type ParsedSlashCommand } from "./CommandRegistry.js";
import { parseNaturalInput } from "./NaturalParser.js";
import { InputBar } from "./InputBar.js";
import { OutputFeed } from "./OutputFeed.js";
import { SplashIntro } from "./SplashIntro.js";
import { StatusBar } from "./StatusBar.js";
import { buildSplashLayout } from "./branding.js";
import { bootstrapProject, formatBootstrapSummary } from "./bootstrap.js";
import { discoverRepoConfig, type DiscoveredRepoConfig, type RepoServiceConfig } from "./repo-config.js";
import { applyMemoryProposals, getConventionHint } from "./memory.js";
import type { FeedEntry, FeedKind, PendingOperation } from "./types.js";
import { getDaemonStatus, startDaemonProcess, stopDaemonProcess } from "../daemon-control.js";

interface AppProps {
  client: DeepLatchClient;
}

interface PendingConfirm {
  message: string;
  onConfirm: () => Promise<void>;
}

interface SubscriptionRecord {
  unsubscribe: () => void;
  reasons: Set<"auto" | "logs">;
}

const SESSION_INPUT_SUFFIX = process.platform === "win32" ? "\r\n" : "\n";
const SELF_TEST_PATTERN = "deeplatch-self-test-ok";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(startedAt: string | undefined): string {
  if (!startedAt) return "-";
  const started = Date.parse(startedAt);
  if (Number.isNaN(started)) return "-";
  const totalSeconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function formatSessionRow(session: Session, includeOwner: boolean, includePorts: boolean): string {
  const status = session.status === "exited" ? `exited(${session.exitCode ?? "?"})` : session.status;
  return [
    session.id.padEnd(18),
    status.padEnd(10),
    ...(includeOwner ? [(session.lease?.owner ?? "-").padEnd(12)] : []),
    ...(includePorts ? [((session.ports?.length ?? 0) > 0 ? session.ports!.join(",") : "-").padEnd(8)] : []),
    (session.pid ? String(session.pid) : "-").padEnd(7),
    formatBytes(session.diskUsageBytes ?? 0).padEnd(10),
    session.command,
  ].join("  ");
}

function formatServiceTable(services: RepoServiceConfig[], runningSessionIds: Set<string>): string[] {
  const pending = services.filter((service) => !runningSessionIds.has(service.id));
  if (pending.length === 0) {
    return [];
  }

  return [
    "",
    "Configured services:",
    "ID                STATUS       PORT     COMMAND",
    "-----------------------------------------------",
    ...pending.map((service) => `${service.id.padEnd(18)}  ${"configured".padEnd(11)}  ${String(service.port ?? "-").padEnd(7)}  ${service.command}`),
  ];
}

function formatSessionTable(sessions: Session[], runningOnly = false, repoConfig?: DiscoveredRepoConfig | null): string[] {
  const filtered = runningOnly ? sessions.filter((session) => session.status === "running") : sessions;
  if (filtered.length === 0) {
    const serviceLines = formatServiceTable(repoConfig?.config.services ?? [], new Set());
    return serviceLines.length > 0 ? ["No sessions found.", ...serviceLines] : ["No sessions found."];
  }

  const includeOwner = filtered.some((session) => Boolean(session.lease?.owner));
  const includePorts = filtered.some((session) => (session.ports?.length ?? 0) > 0);
  const header = [
    "ID".padEnd(18),
    "STATUS".padEnd(10),
    ...(includeOwner ? ["OWNER".padEnd(12)] : []),
    ...(includePorts ? ["PORTS".padEnd(8)] : []),
    "PID".padEnd(7),
    "DISK".padEnd(10),
    "COMMAND",
  ].join("  ");

  return [header, "-".repeat(header.length), ...filtered.map((session) => formatSessionRow(session, includeOwner, includePorts)), ...formatServiceTable(repoConfig?.config.services ?? [], new Set(filtered.map((session) => session.id)))];
}

function splitChunk(buffer: string, chunk: string): { remainder: string; lines: string[] } {
  const combined = buffer + chunk;
  const segments = combined.split(/\r?\n/);
  return { remainder: segments.pop() ?? "", lines: segments.filter((line) => line.length > 0) };
}

function parseExitCode(value: string): number | undefined {
  const match = value.match(/code\s+(\d+)/i);
  return match ? Number(match[1]) : undefined;
}

function getPendingLabel(operation: PendingOperation | undefined, tick: number): PendingOperation | undefined {
  if (!operation) return undefined;
  const elapsedSeconds = Math.max(0, Math.floor((tick - operation.startedAt) / 1000));
  if (operation.kind === "logs") {
    return { ...operation, label: `Streaming [${operation.sessionId ?? "session"}] · Ctrl+C to stop` };
  }
  return { ...operation, label: `${operation.label} (${elapsedSeconds}s · esc to interrupt)` };
}

function tryAutocompleteSessionId(input: string, sessionIds: string[], activeSessionId?: string): string | undefined {
  const needsId = input.match(/^\/(stop|kill|delete|logs|wait|input|lease|observe|context|memory(?:\s+apply)?)\s+([^\s]*)$/i);
  if (!needsId) return undefined;
  const [, command, partial] = needsId;
  if ((command === "input" || command === "wait") && activeSessionId && !partial) return undefined;
  const candidate = sessionIds.find((id) => id.startsWith(partial) && id !== partial);
  if (!candidate) return undefined;
  return input.replace(/([^\s]*)$/, candidate);
}

function buildSelfTestLine(step: number, total: number, label: string, ok: boolean, reason?: string): string {
  return ok
    ? `[${step}/${total}] ${label} ✓`
    : `[${step}/${total}] ${label} ✗${reason ? ` ${reason}` : ""}`;
}

async function waitForDiskArtifacts(sessionId: string, expectedOutput: string): Promise<void> {
  const sessionDir = path.join(getDataDir(), "sessions", sessionId);
  const sessionPath = path.join(sessionDir, "session.json");
  const eventsPath = path.join(sessionDir, "events.jsonl");
  const deadline = Date.now() + 2_000;

  while (Date.now() < deadline) {
    if (existsSync(sessionPath) && existsSync(eventsPath)) {
      const sessionData = JSON.parse(readFileSync(sessionPath, "utf8")) as { pid?: number; startedAt?: string };
      const eventData = readFileSync(eventsPath, "utf8");
      if (typeof sessionData.pid === "number" && typeof sessionData.startedAt === "string" && eventData.includes(expectedOutput)) {
        return;
      }
    }

    await sleep(100);
  }

  throw new Error("session.json or events.jsonl did not persist expected data");
}

export function App({ client }: AppProps): React.ReactElement {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const clientRef = useRef(client);
  const subscriptionsRef = useRef(new Map<string, SubscriptionRecord>());
  const seenSequencesRef = useRef(new Map<string, number>());
  const finalisedSessionsRef = useRef(new Set<string>());
  const activeLogsSessionRef = useRef<string | undefined>(undefined);
  const exitGuardUntilRef = useRef(0);

  const [inputValue, setInputValue] = useState("");
  const [multiline, setMultiline] = useState(false);
  const [showSplash, setShowSplash] = useState(true);
  const [history, setHistory] = useState<string[]>(() => loadHistory());
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [historyDraft, setHistoryDraft] = useState("");
  const [feedEntries, setFeedEntries] = useState<FeedEntry[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [daemonRunning, setDaemonRunning] = useState(false);
  const [daemonStartedAt, setDaemonStartedAt] = useState<string | undefined>(undefined);
  const [totalDiskBytes, setTotalDiskBytes] = useState(0);
  const [repoConfig, setRepoConfig] = useState<DiscoveredRepoConfig | null>(null);
  const [conventionHint, setConventionHint] = useState("");
  const [activeSessionId, setActiveSessionId] = useState<string | undefined>(undefined);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | undefined>(undefined);
  const [pendingOperation, setPendingOperation] = useState<PendingOperation | undefined>(undefined);
  const [clockTick, setClockTick] = useState(Date.now());

  const sessionIds = useMemo(() => sessions.map((session) => session.id), [sessions]);

  const loadRepoConfig = useCallback(async () => {
    setRepoConfig(await discoverRepoConfig(process.cwd()));
  }, []);

  const loadConventionHint = useCallback(() => {
    setConventionHint(getConventionHint(process.cwd()));
  }, []);

  const appendFeed = useCallback((kind: FeedKind, lines: string[] | string) => {
    const normalized = Array.isArray(lines) ? lines : [lines];
    setFeedEntries((current) => [...current, { id: randomUUID(), kind, lines: normalized, timestamp: Date.now() }].slice(-400));
  }, []);

  const removeSubscriptionReason = useCallback((sessionId: string, reason: "auto" | "logs") => {
    const record = subscriptionsRef.current.get(sessionId);
    if (!record) return;
    record.reasons.delete(reason);
    if (record.reasons.size === 0) {
      record.unsubscribe();
      subscriptionsRef.current.delete(sessionId);
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const [status, snapshot] = await Promise.all([getDaemonStatus(), clientRef.current.getSnapshot()]);
      setDaemonRunning(status.running);
      setDaemonStartedAt(status.startedAt);
      setSessions(snapshot.sessions);
      setTotalDiskBytes(snapshot.sessions.reduce((total, session) => total + (session.diskUsageBytes ?? 0), 0));

      for (const session of snapshot.sessions) {
        if (session.status !== "running" && subscriptionsRef.current.has(session.id)) {
          if (!finalisedSessionsRef.current.has(session.id)) {
            const symbol = (session.exitCode ?? 0) === 0 ? "✓" : "✗";
            appendFeed(
              (session.exitCode ?? 0) === 0 ? "success" : session.status === "lost" ? "stderr" : "error",
              session.status === "lost"
                ? `● [${session.id}] Session lost (daemon restart)`
                : `● [${session.id}] Session exited (code ${session.exitCode ?? "?"}) ${symbol}`,
            );
            finalisedSessionsRef.current.add(session.id);
          }
          removeSubscriptionReason(session.id, "auto");
          removeSubscriptionReason(session.id, "logs");
        }
      }
    } catch {
      setDaemonRunning(false);
      setDaemonStartedAt(undefined);
      setSessions([]);
      setTotalDiskBytes(0);
    }
  }, [appendFeed, removeSubscriptionReason]);

  const handleSessionEvent = useCallback((event: SessionEvent) => {
    const lastSeen = seenSequencesRef.current.get(event.sessionId) ?? 0;
    if (event.sequence <= lastSeen) return;
    seenSequencesRef.current.set(event.sessionId, event.sequence);

    if (event.type === "stdout") {
      appendFeed("stdout", `● [${event.sessionId}] > ${event.data}`);
      return;
    }
    if (event.type === "stderr") {
      appendFeed("stderr", `● [${event.sessionId}] > ${event.data}`);
      return;
    }
    if (event.type === "exit") {
      const exitCode = parseExitCode(event.data);
      const success = exitCode === 0;
      appendFeed(success ? "success" : "error", `● [${event.sessionId}] Session exited (code ${exitCode ?? "?"}) ${success ? "✓" : "✗"}`);
      finalisedSessionsRef.current.add(event.sessionId);
      removeSubscriptionReason(event.sessionId, "auto");
      removeSubscriptionReason(event.sessionId, "logs");
      void refreshStatus();
      return;
    }
    if (event.type === "status" && event.reason === "daemon_restart_lost") {
      appendFeed("stderr", `● [${event.sessionId}] Session lost (daemon restart)`);
      finalisedSessionsRef.current.add(event.sessionId);
      removeSubscriptionReason(event.sessionId, "auto");
      removeSubscriptionReason(event.sessionId, "logs");
      void refreshStatus();
      return;
    }
    if (event.type === "status" && event.data !== "Session started") {
      appendFeed("system", `● [${event.sessionId}] ${event.data}`);
    }
  }, [appendFeed, refreshStatus, removeSubscriptionReason]);

  const ensureSubscribed = useCallback(async (sessionId: string, reason: "auto" | "logs") => {
    const existing = subscriptionsRef.current.get(sessionId);
    if (existing) {
      existing.reasons.add(reason);
      return;
    }

    const unsubscribe = await clientRef.current.subscribe(sessionId, handleSessionEvent);
    subscriptionsRef.current.set(sessionId, { unsubscribe, reasons: new Set([reason]) });
  }, [handleSessionEvent]);

  const startLogsStream = useCallback(async (sessionId: string) => {
    if (activeLogsSessionRef.current && activeLogsSessionRef.current !== sessionId) {
      removeSubscriptionReason(activeLogsSessionRef.current, "logs");
    }

    activeLogsSessionRef.current = sessionId;
    setActiveSessionId(sessionId);

    const initialLastSequence = seenSequencesRef.current.get(sessionId) ?? 0;
    const historyLines = await clientRef.current.getOutput(sessionId, undefined, 50);
    for (const line of historyLines) {
      const lastSeen = seenSequencesRef.current.get(sessionId) ?? 0;
      if (line.sequence <= lastSeen) continue;
      seenSequencesRef.current.set(sessionId, line.sequence);
      appendFeed(line.type === "stderr" ? "stderr" : "stdout", `● [${sessionId}] > ${line.line}`);
    }

    await ensureSubscribed(sessionId, "logs");

    const replay = await clientRef.current.getOutput(sessionId, Math.max(initialLastSequence, seenSequencesRef.current.get(sessionId) ?? 0));
    for (const line of replay) {
      const lastSeen = seenSequencesRef.current.get(sessionId) ?? 0;
      if (line.sequence <= lastSeen) continue;
      seenSequencesRef.current.set(sessionId, line.sequence);
      appendFeed(line.type === "stderr" ? "stderr" : "stdout", `● [${sessionId}] > ${line.line}`);
    }

    const latestSession = await clientRef.current.getSession(sessionId);
    if (latestSession.status !== "running") {
      removeSubscriptionReason(sessionId, "logs");
      setPendingOperation(undefined);
      return;
    }

    setPendingOperation({
      kind: "logs",
      label: "Streaming",
      startedAt: Date.now(),
      sessionId,
      cancel: () => {
        removeSubscriptionReason(sessionId, "logs");
        activeLogsSessionRef.current = undefined;
        setPendingOperation(undefined);
      },
    });
  }, [appendFeed, ensureSubscribed, removeSubscriptionReason]);

  const executeShellCommand = useCallback(async (command: string) => {
    if (!command.trim()) {
      appendFeed("error", "Shell command cannot be empty.");
      return;
    }

    let stdoutBuffer = "";
    let stderrBuffer = "";
    const child = spawn(command, {
      shell: true,
      env: process.env,
      cwd: process.cwd(),
      windowsHide: true,
      stdio: "pipe",
    }) as ChildProcessWithoutNullStreams;

    const onChunk = (chunk: Buffer, kind: FeedKind, bufferRef: "stdout" | "stderr") => {
      const parsed = splitChunk(bufferRef === "stdout" ? stdoutBuffer : stderrBuffer, chunk.toString("utf8"));
      if (bufferRef === "stdout") {
        stdoutBuffer = parsed.remainder;
      } else {
        stderrBuffer = parsed.remainder;
      }
      for (const line of parsed.lines) {
        appendFeed(kind, `● [shell] > ${line}`);
      }
    };

    child.stdout.on("data", (chunk) => onChunk(chunk, "shell", "stdout"));
    child.stderr.on("data", (chunk) => onChunk(chunk, "stderr", "stderr"));

    setPendingOperation({
      kind: "shell",
      label: "Processing...",
      startedAt: Date.now(),
      cancel: () => {
        child.kill();
        appendFeed("system", "Shell command interrupted.");
        setPendingOperation(undefined);
      },
    });

    await new Promise<void>((resolve) => {
      child.on("close", (code) => {
        if (stdoutBuffer.trim()) appendFeed("shell", `● [shell] > ${stdoutBuffer.trim()}`);
        if (stderrBuffer.trim()) appendFeed("stderr", `● [shell] > ${stderrBuffer.trim()}`);
        appendFeed(code === 0 ? "success" : "error", `Shell exited with code ${code ?? "?"}`);
        setPendingOperation(undefined);
        resolve();
      });
    });
  }, [appendFeed]);

  const executeWait = useCallback(async (sessionId: string, pattern: string) => {
    const waitClient = new DeepLatchClient();
    setActiveSessionId(sessionId);
    let cancelled = false;

    setPendingOperation({
      kind: "wait",
      label: `Waiting for [${sessionId}]`,
      startedAt: Date.now(),
      sessionId,
      cancel: () => {
        cancelled = true;
        waitClient.disconnect();
        appendFeed("system", `Wait cancelled for ${sessionId}.`);
        setPendingOperation(undefined);
      },
    });

    try {
      const result: WaitForResult = await waitClient.waitForSession(sessionId, pattern, 30_000);
      if (!cancelled) {
        appendFeed(
          result.matched ? "success" : "error",
          result.matched
            ? `Matched /${pattern}/ in ${sessionId} at sequence ${result.sequence ?? "?"}`
            : `Timed out waiting for /${pattern}/ in ${sessionId}`,
        );
      }
    } catch (error) {
      if (!cancelled) {
        appendFeed("error", error instanceof Error ? error.message : String(error));
      }
    } finally {
      waitClient.disconnect();
      setPendingOperation(undefined);
    }
  }, [appendFeed]);

  const executeSelfTest = useCallback(async () => {
    const testSessionId = `repl-self-test-${Date.now()}`;
    const totalSteps = 5;
    let canContinue = true;

    try {
      await clientRef.current.ping();
      appendFeed("success", buildSelfTestLine(1, totalSteps, "Pinging daemon...", true));
    } catch (error) {
      canContinue = false;
      appendFeed("error", buildSelfTestLine(1, totalSteps, "Pinging daemon...", false, error instanceof Error ? error.message : String(error)));
    }

    if (canContinue) {
      try {
        await clientRef.current.startSession({ id: testSessionId, command: `echo ${SELF_TEST_PATTERN}` });
        appendFeed("success", buildSelfTestLine(2, totalSteps, "Creating test session...", true));
      } catch (error) {
        canContinue = false;
        appendFeed("error", buildSelfTestLine(2, totalSteps, "Creating test session...", false, error instanceof Error ? error.message : String(error)));
      }
    } else {
      appendFeed("error", buildSelfTestLine(2, totalSteps, "Creating test session...", false, "skipped"));
    }

    if (canContinue) {
      try {
        const result = await clientRef.current.waitForSession(testSessionId, SELF_TEST_PATTERN, 5_000);
        if (!result.matched) {
          throw new Error("pattern not observed");
        }
        appendFeed("success", buildSelfTestLine(3, totalSteps, "Waiting for output...", true));
      } catch (error) {
        canContinue = false;
        appendFeed("error", buildSelfTestLine(3, totalSteps, "Waiting for output...", false, error instanceof Error ? error.message : String(error)));
      }
    } else {
      appendFeed("error", buildSelfTestLine(3, totalSteps, "Waiting for output...", false, "skipped"));
    }

    if (canContinue) {
      try {
        await waitForDiskArtifacts(testSessionId, SELF_TEST_PATTERN);
        appendFeed("success", buildSelfTestLine(4, totalSteps, "Checking disk persistence...", true));
      } catch (error) {
        canContinue = false;
        appendFeed("error", buildSelfTestLine(4, totalSteps, "Checking disk persistence...", false, error instanceof Error ? error.message : String(error)));
      }
    } else {
      appendFeed("error", buildSelfTestLine(4, totalSteps, "Checking disk persistence...", false, "skipped"));
    }

    try {
      await sleep(200);
      try {
        const session = await clientRef.current.getSession(testSessionId);
        if (session.status === "running") {
          await clientRef.current.stopSession(testSessionId, "SIGTERM");
          await sleep(200);
        }
      } catch {
        // Best effort cleanup.
      }
      try {
        await clientRef.current.deleteSession(testSessionId);
      } catch {
        // Best effort cleanup.
      }
      appendFeed("success", buildSelfTestLine(5, totalSteps, "Cleaning up...", true));
    } catch (error) {
      canContinue = false;
      appendFeed("error", buildSelfTestLine(5, totalSteps, "Cleaning up...", false, error instanceof Error ? error.message : String(error)));
    }

    if (canContinue) {
      appendFeed("success", "✓ All checks passed. DeepLatch is working correctly.");
    }

    await refreshStatus();
  }, [appendFeed, refreshStatus]);

  const executeParsedCommand = useCallback(async (command: ParsedSlashCommand) => {
    switch (command.type) {
      case "help":
        appendFeed("system", HELP_LINES.join("\n"));
        return;
      case "start": {
        const configuredService = repoConfig?.config.services.find((service) => service.id === command.command);
        const mergedContract = configuredService?.contract || command.contract
          ? {
              ...(configuredService?.contract ?? {}),
              ...(command.contract ?? {}),
              file_exists: [
                ...(configuredService?.contract?.file_exists ?? []),
                ...(command.contract?.file_exists ?? []),
              ].filter((value, index, all) => all.indexOf(value) === index),
            }
          : undefined;
        const id = command.id ?? configuredService?.id ?? `cli-${Date.now()}`;
        const session = await clientRef.current.startSession({
          id,
          command: configuredService?.command ?? command.command,
          chain: command.chain,
          contract: mergedContract,
          stallThresholdMs: command.stallThresholdMs,
        });
        setActiveSessionId(session.id);
        appendFeed("info", [
          `Started session ${session.id}`,
          `  Command: ${session.command}`,
          `  PID: ${session.pid ?? "pending"}  |  Status: ${session.status}`,
          ...(session.contract ? [`  Contract: ${JSON.stringify(session.contract)}`] : []),
          ...(session.chain?.onSuccess
            ? [`  Then: ${session.chain.onSuccess.command}${session.chain.onSuccess.id ? `  ->  ${session.chain.onSuccess.id}` : ""}`]
            : []),
        ]);
        await ensureSubscribed(session.id, "auto");
        await refreshStatus();
        return;
      }
      case "stop":
        await clientRef.current.stopSession(command.id, "SIGTERM");
        appendFeed("info", `Requested stop for ${command.id}`);
        await refreshStatus();
        return;
      case "kill":
        setPendingConfirm({
          message: `Confirm kill ${command.id}? [y/N]`,
          onConfirm: async () => {
            await clientRef.current.stopSession(command.id, "SIGKILL");
            appendFeed("info", `Requested kill for ${command.id}`);
            await refreshStatus();
          },
        });
        appendFeed("system", `Confirm kill ${command.id}? [y/N]`);
        return;
      case "delete":
        setPendingConfirm({
          message: `Confirm delete ${command.id}? [y/N]`,
          onConfirm: async () => {
            await clientRef.current.deleteSession(command.id);
            appendFeed("info", `Deleted ${command.id}`);
            await refreshStatus();
          },
        });
        appendFeed("system", `Confirm delete ${command.id}? [y/N]`);
        return;
      case "list": {
        const snapshot = await clientRef.current.getSnapshot();
        setSessions(snapshot.sessions);
        setTotalDiskBytes(snapshot.sessions.reduce((total, session) => total + (session.diskUsageBytes ?? 0), 0));
        appendFeed("system", formatSessionTable(snapshot.sessions, command.runningOnly, repoConfig));
        return;
      }
      case "resources": {
        if (command.port) {
          const resource = await clientRef.current.findResource(command.port);
          appendFeed("system", resource ? JSON.stringify(resource, null, 2).split(/\r?\n/) : `No tracked owner for port ${command.port}.`);
          return;
        }

        const resources = await clientRef.current.getResources();
        appendFeed(
          "system",
          resources.length > 0
            ? [
                "PORT     STATUS    SESSION            PID     COMMAND",
                "------------------------------------------------------",
                ...resources.map((resource) => `${String(resource.port).padEnd(8)} ${resource.status.padEnd(8)} ${resource.sessionId.padEnd(18)} ${String(resource.pid).padEnd(7)} ${resource.command}`),
              ]
            : ["No tracked resources found."],
        );
        return;
      }
      case "logs":
        await startLogsStream(command.id);
        return;
      case "summary": {
        const summary = await clientRef.current.getSessionSummary(command.id);
        appendFeed("system", [
          summary.headline,
          summary.summary,
          ...summary.tail.map((line) => `[${summary.session.id}] ${line.line}`),
        ]);
        return;
      }
      case "wait":
        await executeWait(command.id, command.pattern);
        return;
      case "input":
        await clientRef.current.sendInput(command.id, /(?:\r|\n)$/.test(command.text) ? command.text : `${command.text}${SESSION_INPUT_SUFFIX}`);
        appendFeed("info", `Sent input to ${command.id}`);
        await refreshStatus();
        return;
      case "snapshot": {
        const snapshot = await clientRef.current.getSnapshot();
        appendFeed("system", JSON.stringify(snapshot, null, 2).split(/\r?\n/));
        return;
      }
      case "prune": {
        if (command.confirm) {
          const result = await clientRef.current.pruneSessions();
          appendFeed("success", `Pruned ${result.deletedSessions.length} sessions and freed ${formatBytes(result.bytesFreed)}.`);
          await refreshStatus();
          return;
        }
        const preview = await clientRef.current.pruneSessions({ dryRun: true });
        if (preview.deletedSessions.length === 0) {
          appendFeed("system", "Nothing to prune.");
          return;
        }
        setPendingConfirm({
          message: `Confirm prune ${preview.deletedSessions.length} sessions (${formatBytes(preview.bytesFreed)})? [y/N]`,
          onConfirm: async () => {
            const result = await clientRef.current.pruneSessions();
            appendFeed("success", `Pruned ${result.deletedSessions.length} sessions and freed ${formatBytes(result.bytesFreed)}.`);
            await refreshStatus();
          },
        });
        appendFeed("system", `Confirm prune ${preview.deletedSessions.length} sessions (${formatBytes(preview.bytesFreed)})? [y/N]`);
        return;
      }
      case "lease": {
        const result = await clientRef.current.acquireSession(command.id);
        if (result.granted) {
          setActiveSessionId(command.id);
          await ensureSubscribed(command.id, "auto");
        }
        appendFeed(result.granted ? "success" : "error", result.granted ? `Acquired driver lease for ${command.id}.` : `Lease denied for ${command.id}; owned by ${result.lease?.owner ?? "another client"}.`);
        await refreshStatus();
        return;
      }
      case "observe": {
        const result = await clientRef.current.observeSession(command.id);
        if (result.granted) {
          setActiveSessionId(command.id);
          await ensureSubscribed(command.id, "auto");
        }
        appendFeed(result.granted ? "success" : "error", result.granted ? `Observing ${command.id}.` : `Could not observe ${command.id}.`);
        await refreshStatus();
        return;
      }
      case "memory": {
        if (command.action === "init") {
          const result = await bootstrapProject(process.cwd());
          appendFeed(result.configCreated || result.agentsCreated ? "success" : "system", formatBootstrapSummary(result));
          await loadRepoConfig();
          loadConventionHint();
          return;
        }

        const memory = await clientRef.current.getMemoryProposals(command.id!);
        if (command.action === "apply") {
          if (memory.proposals.length === 0) {
            appendFeed("system", `No memory proposals recorded for ${command.id}.`);
            return;
          }

          const applied = await applyMemoryProposals(process.cwd(), memory.proposals);
          if (!applied) {
            appendFeed("system", "No existing .deeplatch/conventions.md found. DeepLatch keeps running normally; create one manually if you want to apply proposals.");
            return;
          }

          appendFeed(
            "success",
            applied.applied > 0
              ? `Applied ${applied.applied} memory proposals to ${applied.path}`
              : `No new memory proposals to apply; ${applied.path} already contains them.`,
          );
          loadConventionHint();
          return;
        }

        appendFeed(
          "system",
          memory.proposals.length > 0
            ? [
                `Memory proposals for ${command.id}:`,
                ...memory.proposals.map((proposal, index) => `${index + 1}. [${proposal.confidence}] ${proposal.suggestion} (${proposal.source})`),
              ]
            : [`No memory proposals recorded for ${command.id}.`],
        );
        return;
      }
      case "init": {
        const result = await bootstrapProject(process.cwd());
        appendFeed(result.configCreated || result.agentsCreated ? "success" : "system", formatBootstrapSummary(result));
        await loadRepoConfig();
        loadConventionHint();
        return;
      }
      case "daemon": {
        if (command.action === "start") {
          appendFeed("success", JSON.stringify(await startDaemonProcess(), null, 2).split(/\r?\n/));
        } else if (command.action === "stop") {
          appendFeed("info", JSON.stringify(await stopDaemonProcess(), null, 2).split(/\r?\n/));
        } else {
          appendFeed("system", JSON.stringify(await getDaemonStatus(), null, 2).split(/\r?\n/));
        }
        await refreshStatus();
        return;
      }
      case "test":
        await executeSelfTest();
        return;
      case "clear":
        setFeedEntries([]);
        return;
      case "clear-context":
        setActiveSessionId(undefined);
        if (activeLogsSessionRef.current) {
          removeSubscriptionReason(activeLogsSessionRef.current, "logs");
          activeLogsSessionRef.current = undefined;
        }
        setPendingOperation(undefined);
        appendFeed("system", "Cleared active session context.");
        return;
      case "context":
        if (command.id) {
          const context = await clientRef.current.getSessionContext(command.id);
          setActiveSessionId(command.id);
          appendFeed("system", JSON.stringify(context, null, 2).split(/\r?\n/));
          return;
        }
        appendFeed("system", [
          `Daemon uptime: ${formatDuration(daemonStartedAt)}`,
          `Active sessions: ${sessions.filter((session) => session.status === "running").length} running, ${sessions.filter((session) => session.status !== "running").length} not running`,
          `Ring buffer: ${BUFFER_SIZE.toLocaleString()} lines/session`,
          `Disk usage: ${formatBytes(totalDiskBytes)} total`,
          `Event log rotation: enabled (${formatBytes(MAX_EVENT_LOG_BYTES)} cap)`,
          `Session retention: ${Math.round(SESSION_RETENTION_MS / (60 * 60 * 1000))}h`,
          `Client ID: ${clientRef.current.getClientId()}`,
          ...(repoConfig ? [`Repo config: ${repoConfig.path}`] : []),
        ]);
        return;
      case "exit":
        exit();
        return;
      default:
        return;
    }
  }, [appendFeed, daemonStartedAt, ensureSubscribed, executeSelfTest, executeWait, exit, loadConventionHint, loadRepoConfig, refreshStatus, removeSubscriptionReason, repoConfig, sessions, startLogsStream, totalDiskBytes]);

  const submitInput = useCallback(async (overrideValue?: string) => {
    const submitted = overrideValue ?? inputValue;
    const trimmed = submitted.trim();
    setInputValue("");
    setMultiline(false);
    setHistoryIndex(null);
    if (trimmed.length === 0) return;

    setShowSplash(false);
    setHistory(appendHistory(trimmed));

    if (pendingConfirm) {
      if (/^(y|yes)$/i.test(trimmed)) {
        const confirm = pendingConfirm;
        setPendingConfirm(undefined);
        await confirm.onConfirm();
      } else {
        setPendingConfirm(undefined);
        appendFeed("system", "Cancelled.");
      }
      return;
    }

    appendFeed("command", submitted.split(/\r?\n/).map((line, index) => `${index === 0 ? ">" : "|"} ${line}`));

    if (trimmed.startsWith("/")) {
      await executeParsedCommand(parseSlashCommand(trimmed, { activeSessionId }));
      return;
    }
    if (trimmed.startsWith("!")) {
      await executeShellCommand(trimmed.slice(1).trim());
      return;
    }
    const natural = parseNaturalInput(trimmed);
    if (natural) {
      appendFeed("system", `-> ${natural}`);
      await executeParsedCommand(parseSlashCommand(natural, { activeSessionId }));
      return;
    }
    appendFeed("error", "Unknown input. Use /help, ! for shell, or a supported shorthand.");
  }, [activeSessionId, appendFeed, executeParsedCommand, executeShellCommand, inputValue, pendingConfirm]);

  const historyUp = useCallback(() => {
    if (history.length === 0) return;
    setHistoryIndex((current) => {
      if (current === null) {
        setHistoryDraft(inputValue);
        setInputValue(history[history.length - 1] ?? "");
        return history.length - 1;
      }
      const nextIndex = Math.max(0, current - 1);
      setInputValue(history[nextIndex] ?? "");
      return nextIndex;
    });
  }, [history, inputValue]);

  const historyDown = useCallback(() => {
    if (historyIndex === null) return;
    const nextIndex = historyIndex + 1;
    if (nextIndex >= history.length) {
      setHistoryIndex(null);
      setInputValue(historyDraft);
      return;
    }
    setHistoryIndex(nextIndex);
    setInputValue(history[nextIndex] ?? "");
  }, [history, historyDraft, historyIndex]);

  useInput((input, key) => {
    void (async () => {
      if (key.ctrl && input.toLowerCase() === "j") {
        setInputValue((current) => `${current}\n`);
        setMultiline(true);
        return;
      }
      if (key.upArrow) {
        historyUp();
        return;
      }
      if (key.downArrow) {
        historyDown();
        return;
      }
      if (key.tab) {
        const completed = tryAutocompleteSessionId(inputValue, sessionIds, activeSessionId);
        if (completed) {
          setInputValue(completed);
        }
        return;
      }
      if (key.escape) {
        if (pendingOperation) {
          pendingOperation.cancel();
          return;
        }
        setInputValue("");
        setMultiline(false);
        return;
      }
      if (key.ctrl && input.includes("\u0003")) {
        if (pendingOperation) {
          pendingOperation.cancel();
          return;
        }
        if (Date.now() < exitGuardUntilRef.current) {
          exit();
          return;
        }
        exitGuardUntilRef.current = Date.now() + 2_000;
        appendFeed("system", "Press Ctrl+C again or run /exit to quit.");
        return;
      }
      if (key.backspace || key.delete) {
        setInputValue((current) => current.slice(0, -1));
        return;
      }

      let nextValue = inputValue;
      let shouldSubmit = false;
      let forceMultiline = false;

      for (const char of input) {
        if (char === "\r") {
          if (nextValue.endsWith("\\")) {
            nextValue = `${nextValue.slice(0, -1)}\n`;
            forceMultiline = true;
          } else {
            shouldSubmit = true;
          }
          continue;
        }
        if (char === "\n") {
          if (nextValue.endsWith("\\")) {
            nextValue = `${nextValue.slice(0, -1)}\n`;
            forceMultiline = true;
          } else {
            shouldSubmit = true;
          }
          continue;
        }
        if (char === "\u0003") {
          continue;
        }
        nextValue = `${nextValue}${char}`;
      }

      if (nextValue !== inputValue) {
        setInputValue(nextValue);
      }
      if (forceMultiline) {
        setMultiline(true);
      }
      if (shouldSubmit) {
        await submitInput(nextValue);
      }
    })().catch((error) => {
      appendFeed("error", error instanceof Error ? error.message : String(error));
    });
  }, { isActive: true });

  useEffect(() => {
    void refreshStatus();
    void loadRepoConfig();
    loadConventionHint();
    const refreshTimer = setInterval(() => {
      void refreshStatus();
    }, 3_000);
    const tickTimer = setInterval(() => {
      setClockTick(Date.now());
    }, 250);

    return () => {
      clearInterval(refreshTimer);
      clearInterval(tickTimer);
      for (const record of subscriptionsRef.current.values()) {
        record.unsubscribe();
      }
      subscriptionsRef.current.clear();
      clientRef.current.disconnect();
    };
  }, [loadConventionHint, loadRepoConfig, refreshStatus]);

  const pending = useMemo(() => getPendingLabel(pendingOperation, clockTick), [clockTick, pendingOperation]);
  const splashHeight = showSplash ? buildSplashLayout(stdout.columns ?? 100).height + (conventionHint ? 1 : 0) : 0;
  const maxFeedLines = Math.max(8, (stdout.rows ?? 30) - inputValue.split("\n").length - 9 - splashHeight);

  return (
    <>
      <StatusBar
        version={DEEPLATCH_VERSION}
        daemonRunning={daemonRunning}
        sessionCount={sessions.length}
        totalDiskBytes={totalDiskBytes}
        activeSessionId={activeSessionId}
      />
      <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} marginTop={1}>
        {showSplash ? <SplashIntro width={stdout.columns ?? 100} conventionHint={conventionHint} /> : null}
        <OutputFeed entries={feedEntries} pendingOperation={pending} maxLines={maxFeedLines} />
        <Box marginTop={1}>
          <InputBar value={inputValue} multiline={multiline} />
        </Box>
      </Box>
      <Box marginTop={1}>
        <Text dimColor>/ for commands · ! for shell · tab to autocomplete</Text>
      </Box>
    </>
  );
}
