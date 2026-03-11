import { EventEmitter } from "node:events";
import net from "node:net";
import { IPC_NOTIFICATION_METHODS } from "../shared/constants.js";
import { DeepLatchError } from "../shared/errors.js";
import { getSocketPath } from "../shared/ipc-transport.js";
import type { ErrorCode } from "../shared/errors.js";
import type {
  Capabilities,
  OutputLine,
  PruneSessionsParams,
  PruneSessionsResult,
  Session,
  SessionContext,
  SessionConventions,
  SessionListParams,
  SessionMemoryProposals,
  SessionResource,
  SessionSummary,
  SessionUpdatePatch,
  Snapshot,
  StartSessionParams,
  WaitForResult,
} from "../shared/types.js";
import type {
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcResponse,
  SessionEventNotification,
} from "./protocol.js";

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (error: unknown) => void;
}

function parseRpcError(error: { message: string; data?: unknown }): DeepLatchError {
  if (!error.data || typeof error.data !== "object") {
    return new DeepLatchError("ERR_INTERNAL", error.message);
  }

  const data = error.data as Record<string, unknown>;
  const rawCode = data.code;
  const code = typeof rawCode === "string" ? (rawCode as ErrorCode) : "ERR_INTERNAL";

  const details: Record<string, unknown> = { ...data };
  delete details.code;

  return new DeepLatchError(code, error.message, details);
}

export class DeepLatchClient extends EventEmitter {
  private readonly socketPath: string;
  private readonly clientId: string;
  private socket?: net.Socket;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private readonly subscriptionCounts = new Map<string, number>();

  public constructor(socketPath = getSocketPath(), clientId = process.env.DEEPLATCH_CLIENT_ID ?? `deeplatch-${process.pid}-${Math.random().toString(16).slice(2, 10)}`) {
    super();
    this.socketPath = socketPath;
    this.clientId = clientId;
  }

  public getClientId(): string {
    return this.clientId;
  }

  public async connect(): Promise<void> {
    if (this.socket && !this.socket.destroyed) {
      return;
    }

    this.socket = await new Promise<net.Socket>((resolve, reject) => {
      const socket = net.createConnection(this.socketPath, () => resolve(socket));
      socket.once("error", reject);
    });

    this.socket.on("data", (chunk) => this.handleChunk(chunk.toString("utf8")));
    this.socket.on("error", (error) => {
      this.failAllPending(new DeepLatchError("ERR_DAEMON_UNAVAILABLE", (error as Error).message));
    });
    this.socket.on("close", () => {
      this.failAllPending(new DeepLatchError("ERR_DAEMON_UNAVAILABLE", "daemon connection closed"));
    });
  }

  public disconnect(): void {
    this.socket?.end();
    this.socket?.destroy();
    this.socket = undefined;
    this.subscriptionCounts.clear();
    this.removeAllListeners(IPC_NOTIFICATION_METHODS.SESSION_EVENT);
  }

  public async startSession(params: StartSessionParams): Promise<Session> {
    const result = await this.request<{ session: Session }>("session.start", {
      ...params,
      cwd: params.cwd ?? process.cwd(),
    });
    return result.session;
  }

  public async getSession(id: string): Promise<Session> {
    return await this.request<Session>("session.get", { id });
  }

  public async listSessions(params: SessionListParams = {}): Promise<Session[]> {
    return await this.request<Session[]>("session.list", params);
  }

  public async updateSession(id: string, patch: SessionUpdatePatch): Promise<Session> {
    return await this.request<Session>("session.update", { id, patch });
  }

  public async deleteSession(id: string): Promise<{ deleted: boolean }> {
    return await this.request<{ deleted: boolean }>("session.delete", { id });
  }

  public async getOutput(id: string, sinceSequence?: number, count?: number): Promise<OutputLine[]> {
    return await this.request<OutputLine[]>("session.getOutput", { id, sinceSequence, count });
  }

  public async getSessionContext(id: string, sinceSequence?: number): Promise<SessionContext> {
    return await this.request<SessionContext>("session.getContext", { id, sinceSequence });
  }

  public async getConventions(id: string): Promise<SessionConventions> {
    return await this.request<SessionConventions>("session.getConventions", { id });
  }

  public async getMemoryProposals(id: string): Promise<SessionMemoryProposals> {
    return await this.request<SessionMemoryProposals>("session.getMemoryProposals", { id });
  }

  public async getSessionSummary(id: string, tailLines?: number): Promise<SessionSummary> {
    return await this.request<SessionSummary>("session.summary", { id, tailLines });
  }

  public async stopSession(id: string, signal?: string): Promise<{ stopped: true }> {
    return await this.request<{ stopped: true }>("session.stop", { id, signal, clientId: this.clientId });
  }

  public async sendInput(id: string, input: string): Promise<{ accepted: true }> {
    return await this.request<{ accepted: true }>("session.sendInput", { id, input, clientId: this.clientId });
  }

  public async waitForSession(id: string, pattern: string, timeoutMs?: number, flags?: string): Promise<WaitForResult> {
    return await this.request<WaitForResult>("session.waitFor", { id, pattern, timeoutMs, flags });
  }

  public async subscribe(id: string, listener: (event: SessionEventNotification["params"]) => void): Promise<() => void> {
    const activeCount = this.subscriptionCounts.get(id) ?? 0;
    if (activeCount === 0) {
      await this.request<{ subscribed: boolean }>("session.subscribe", { id });
    }

    const wrapped = (event: SessionEventNotification["params"]): void => {
      if (event?.sessionId === id) {
        listener(event);
      }
    };

    this.on(IPC_NOTIFICATION_METHODS.SESSION_EVENT, wrapped);
    this.subscriptionCounts.set(id, activeCount + 1);

    let closed = false;
    return () => {
      if (closed) {
        return;
      }

      closed = true;
      this.off(IPC_NOTIFICATION_METHODS.SESSION_EVENT, wrapped);

      const remaining = Math.max((this.subscriptionCounts.get(id) ?? 1) - 1, 0);
      if (remaining === 0) {
        this.subscriptionCounts.delete(id);
        void this.request<{ unsubscribed: boolean }>("session.unsubscribe", { id }).catch(() => {
          // Ignore network teardown race conditions.
        });
        return;
      }

      this.subscriptionCounts.set(id, remaining);
    };
  }

  public async getSnapshot(): Promise<Snapshot> {
    return await this.request<Snapshot>("system.snapshot", {});
  }

  public async pruneSessions(params: PruneSessionsParams = {}): Promise<PruneSessionsResult> {
    return await this.request<PruneSessionsResult>("system.prune", params);
  }

  public async getResources(): Promise<SessionResource[]> {
    return await this.request<SessionResource[]>("system.getResources", {});
  }

  public async findResource(port: number): Promise<SessionResource | null> {
    return await this.request<SessionResource | null>("system.findResource", { port });
  }

  public async acquireSession(id: string, role: "driver" | "observer" = "driver", ttlMs?: number): Promise<{ granted: boolean; lease?: Session["lease"] }> {
    return await this.request<{ granted: boolean; lease?: Session["lease"] }>("session.acquire", { id, clientId: this.clientId, role, ttlMs });
  }

  public async observeSession(id: string, ttlMs?: number): Promise<{ granted: boolean; lease?: Session["lease"] }> {
    return await this.request<{ granted: boolean; lease?: Session["lease"] }>("session.observe", { id, clientId: this.clientId, role: "observer", ttlMs });
  }

  public async releaseSession(id: string): Promise<{ released: boolean }> {
    return await this.request<{ released: boolean }>("session.release", { id, clientId: this.clientId });
  }

  public async getCapabilities(): Promise<Capabilities> {
    return await this.request<Capabilities>("system.capabilities", {});
  }

  public async ping(): Promise<{ ok: true }> {
    return await this.request<{ ok: true }>("system.ping", {});
  }

  private async request<T>(method: string, params: unknown): Promise<T> {
    await this.connect();

    if (!this.socket) {
      throw new DeepLatchError("ERR_DAEMON_UNAVAILABLE", "socket unavailable");
    }

    const id = this.nextId;
    this.nextId += 1;

    const request: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      params,
    };

    const payload = `${JSON.stringify(request)}\n`;

    return await new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket!.write(payload, "utf8", (error) => {
        if (!error) {
          return;
        }

        this.pending.delete(id);
        reject(new DeepLatchError("ERR_DAEMON_UNAVAILABLE", error.message));
      });
    });
  }

  private handleChunk(chunk: string): void {
    this.buffer += chunk;

    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);

      if (line.length > 0) {
        this.handleLine(line);
      }

      newlineIndex = this.buffer.indexOf("\n");
    }
  }

  private handleLine(line: string): void {
    let message: JsonRpcResponse | JsonRpcNotification;
    try {
      message = JSON.parse(line) as JsonRpcResponse | JsonRpcNotification;
    } catch {
      return;
    }

    if ("method" in message && message.method === IPC_NOTIFICATION_METHODS.SESSION_EVENT) {
      this.emit(IPC_NOTIFICATION_METHODS.SESSION_EVENT, (message as SessionEventNotification).params);
      return;
    }

    if (!("id" in message)) {
      return;
    }

    const pending = this.pending.get(Number(message.id));
    if (!pending) {
      return;
    }

    this.pending.delete(Number(message.id));

    if ("error" in message) {
      pending.reject(parseRpcError(message.error));
      return;
    }

    pending.resolve(message.result);
  }

  private failAllPending(error: DeepLatchError): void {
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }

    this.pending.clear();
  }
}
