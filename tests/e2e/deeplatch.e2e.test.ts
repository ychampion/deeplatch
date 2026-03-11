import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DeepLatchClient } from "../../src/api/client.js";
import type { Session } from "../../src/shared/types.js";
import { runCli, startDaemon, unixOrWindowsCommand, waitForCondition, type DaemonHandle } from "./helpers.js";

describe("DeepLatch end-to-end", () => {
  let daemon: DaemonHandle;
  let client: DeepLatchClient;

  beforeAll(async () => {
    daemon = await startDaemon();
    process.env.DEEPLATCH_DATA_DIR = daemon.dataDir;
    process.env.DEEPLATCH_SOCKET_PATH = daemon.socketPath;

    client = new DeepLatchClient(daemon.socketPath);
    await client.connect();
    await client.ping();
  }, 30_000);

  afterAll(async () => {
    client.disconnect();
    await daemon.stop();
  });

  it("runs a real command and reads output through wait_for + get_output", async () => {
    const id = "e2e-api-echo";
    const marker = "DEEPLATCH_E2E_HELLO";

    await client.startSession({
      id,
      command: unixOrWindowsCommand(`echo ${marker}`, `Write-Output ${marker}`),
    });

    const waitResult = await client.waitForSession(id, marker, 10_000);
    expect(waitResult.matched).toBe(true);

    const lines = await client.getOutput(id, undefined, 50);
    expect(lines.some((line) => line.line.includes(marker))).toBe(true);

    await waitForSessionExit(client, id, 10_000);
  });

  it("enforces no_output_timeout end-to-end", async () => {
    const id = "e2e-timeout";

    await client.startSession({
      id,
      command: unixOrWindowsCommand("sleep 5", "Start-Sleep -Seconds 5"),
      noOutputTimeoutMs: 1_000,
    });

    const session = await waitForSessionExit(client, id, 10_000);
    expect(session.failureReason).toBe("no_output_timeout");
  });

  it("accepts send_input and matches the echoed line", async () => {
    try {
      const id = "e2e-input";

      await client.startSession({
        id,
        command: unixOrWindowsCommand(
          "read line; echo ECHO:$line",
          "$line = [Console]::In.ReadLine(); Write-Output \"ECHO:$line\"",
        ),
      });

      await client.sendInput(id, "hello-e2e\r\n");
      const waitResult = await client.waitForSession(id, "ECHO:hello-e2e", 10_000);

      expect(waitResult.matched).toBe(true);

      const session = await waitForSessionExit(client, id, 10_000);
      expect(session.status).toBe("exited");
    } catch (error) {
      throw new Error(
        `send_input e2e failed: ${error instanceof Error ? error.message : "unknown"}\n` +
          `daemon stderr:\n${daemon.stderr}\n` +
          `daemon stdout:\n${daemon.stdout}\n`,
      );
    }
  });

  it("executes CLI start/list/logs/wait-for/delete against live daemon", async () => {
    try {
      const id = "e2e-cli";
      const marker = "DEEPLATCH_CLI_HELLO";
      const env = {
        DEEPLATCH_DATA_DIR: daemon.dataDir,
        DEEPLATCH_SOCKET_PATH: daemon.socketPath,
        DEEPLATCH_LOG_LEVEL: "error",
      };

      const start = await runCli(
        [
          "start",
          ...unixOrWindowsParts("echo $DEEPLATCH_CLI_VAR", "Write-Output $env:DEEPLATCH_CLI_VAR"),
          "--id",
          id,
          "--env",
          `DEEPLATCH_CLI_VAR=${marker}`,
          "--tag",
          "team=cli",
          "--metadata",
          '{"owner":"e2e"}',
          "--correlation-id",
          "trace-cli-e2e",
        ],
        env,
      );
      expect(start.code).toBe(0);
      expect(start.stdout).toContain('"correlationId": "trace-cli-e2e"');

      const ping = await runCli(["ping"], env);
      expect(ping.code).toBe(0);
      expect(ping.stdout).toContain('"ok": true');

      const capabilities = await runCli(["capabilities"], env);
      expect(capabilities.code).toBe(0);
      expect(capabilities.stdout).toContain('"maxConcurrentSessions"');

      const get = await runCli(["get", id], env);
      expect(get.code).toBe(0);
      expect(get.stdout).toContain('"team": "cli"');
      expect(get.stdout).toContain('"owner": "e2e"');
      expect(get.stdout).toContain('"correlationId": "trace-cli-e2e"');

      const update = await runCli(["update", id, "--tag", "phase=e2e", "--metadata", '{"priority":1}'], env);
      expect(update.code).toBe(0);
      expect(update.stdout).toContain('"phase": "e2e"');
      expect(update.stdout).toContain('"priority": 1');

      const wait = await runCli(["wait-for", id, "--pattern", marker, "--timeout-ms", "10000"], env);
      expect(wait.code).toBe(0);
      expect(wait.stdout).toContain('"matched": true');

      const logs = await runCli(["logs", id, "-n", "20"], env);
      expect(logs.code).toBe(0);
      expect(logs.stdout).toContain(marker);

      const list = await runCli(["list", "--json"], env);
      expect(list.code).toBe(0);
      expect(list.stdout).toContain(id);

      const del = await runCli(["delete", id], env);
      expect(del.code).toBe(0);
      expect(del.stdout).toContain('"deleted": true');
    } catch (error) {
      throw new Error(
        `cli e2e failed: ${error instanceof Error ? error.message : "unknown"}\n` +
          `daemon stderr:\n${daemon.stderr}\n` +
          `daemon stdout:\n${daemon.stdout}\n`,
      );
    }
  }, 40_000);

  it("summarizes failed sessions through the CLI", async () => {
    const id = "e2e-summary";
    const env = {
      DEEPLATCH_DATA_DIR: daemon.dataDir,
      DEEPLATCH_SOCKET_PATH: daemon.socketPath,
      DEEPLATCH_LOG_LEVEL: "error",
    };

    await client.startSession({
      id,
      command: unixOrWindowsCommand(
        "echo compiling && echo cannot find module left-pad && exit 1",
        "Write-Output compiling; Write-Output 'cannot find module left-pad'; exit 1",
      ),
    });

    await waitForSessionExit(client, id, 10_000);

    const result = await runCli(["summary", id], env);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("failed at line");
    expect(result.stdout).toContain("cannot find module left-pad");
  });

  it("shows compact runtime context through the CLI", async () => {
    const id = "e2e-context";
    const env = {
      DEEPLATCH_DATA_DIR: daemon.dataDir,
      DEEPLATCH_SOCKET_PATH: daemon.socketPath,
      DEEPLATCH_LOG_LEVEL: "error",
    };

    await client.startSession({
      id,
      command: unixOrWindowsCommand(
        "echo first && echo error: missing dependency 1>&2 && echo failed 1>&2 && echo fatal retry aborted 1>&2",
        "Write-Output first; [Console]::Error.WriteLine('error: missing dependency'); [Console]::Error.WriteLine('failed'); [Console]::Error.WriteLine('fatal retry aborted')",
      ),
    });

    await waitForSessionExit(client, id, 10_000);

    const result = await runCli(["context", id, "--json"], env);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('"sessionId": "e2e-context"');
    expect(result.stdout).toContain('"incidents"');
    expect(result.stdout).toContain('"stderr_spike"');
  });

  it("starts chained sessions after a successful CLI start", async () => {
    const parentId = "e2e-chain-parent";
    const childId = "e2e-chain-child";
    const childMarker = "DEEPLATCH_CHAIN_CHILD";
    const env = {
      DEEPLATCH_DATA_DIR: daemon.dataDir,
      DEEPLATCH_SOCKET_PATH: daemon.socketPath,
      DEEPLATCH_LOG_LEVEL: "error",
    };

    const start = await runCli(
      [
        "start",
        ...unixOrWindowsParts("echo parent-done", "Write-Output parent-done"),
        "--id",
        parentId,
        "--then",
        unixOrWindowsCommand(`echo ${childMarker}`, `Write-Output ${childMarker}`),
        "--then-id",
        childId,
      ],
      env,
    );

    expect(start.code).toBe(0);

    await waitForCondition(async () => {
      try {
        await client.getSession(childId);
        return true;
      } catch {
        return false;
      }
    }, 10_000);

    const childWait = await client.waitForSession(childId, childMarker, 10_000);
    expect(childWait.matched).toBe(true);

    const parent = await client.getSession(parentId);
    const child = await waitForSessionExit(client, childId, 10_000);

    expect(parent.chain?.status).toBe("started");
    expect(parent.chain?.childSessionId).toBe(childId);
    expect(child.spawnedBySessionId).toBe(parentId);
  }, 30_000);
});

async function waitForSessionExit(client: DeepLatchClient, id: string, timeoutMs: number): Promise<Session> {
  let latest: Session | undefined;

  await waitForCondition(async () => {
    latest = await client.getSession(id);
    return latest.status !== "running";
  }, timeoutMs);

  if (!latest) {
    throw new Error("Session state not available");
  }

  return latest;
}

function unixOrWindowsParts(unixCommand: string, windowsCommand: string): string[] {
  const command = process.platform === "win32" ? windowsCommand : unixCommand;
  return command.split(" ");
}
