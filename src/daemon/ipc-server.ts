import net from "node:net";
import { IPC_METHODS, IPC_NOTIFICATION_METHODS } from "../shared/constants.js";
import { normalizeError } from "../shared/errors.js";
import { ensureDataDir, getSocketPath, removeSocketIfPresent } from "../shared/ipc-transport.js";
import { logger } from "../shared/logger.js";
import type { SessionEvent } from "../shared/types.js";
import type { JsonRpcRequest } from "../api/protocol.js";
import { SessionManager } from "./session-manager.js";

interface IpcServerOptions {
  manager: SessionManager;
  socketPath?: string;
}

export class IpcServer {
  private readonly manager: SessionManager;
  private readonly socketPath: string;
  private server?: net.Server;
  private readonly socketBuffers = new WeakMap<net.Socket, string>();
  private readonly socketSubscriptions = new WeakMap<net.Socket, Map<string, () => void>>();

  public constructor(options: IpcServerOptions) {
    this.manager = options.manager;
    this.socketPath = options.socketPath ?? getSocketPath();
  }

  public async start(): Promise<void> {
    await ensureDataDir();
    await removeSocketIfPresent(this.socketPath);

    this.server = net.createServer((socket) => {
      this.socketBuffers.set(socket, "");
      this.socketSubscriptions.set(socket, new Map());

      socket.on("data", (chunk) => this.handleSocketData(socket, chunk.toString("utf8")));
      socket.on("close", () => this.cleanupSocket(socket));
      socket.on("error", () => this.cleanupSocket(socket));
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(this.socketPath, () => resolve());
    });

    logger.info({ socketPath: this.socketPath }, "DeepLatch IPC server listening");
  }

  public async stop(): Promise<void> {
    if (!this.server) {
      return;
    }

    await new Promise<void>((resolve) => {
      this.server!.close(() => resolve());
    });

    this.server = undefined;
    await removeSocketIfPresent(this.socketPath);
  }

  private handleSocketData(socket: net.Socket, chunk: string): void {
    const existing = this.socketBuffers.get(socket) ?? "";
    let buffer = existing + chunk;

    let index = buffer.indexOf("\n");
    while (index !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);

      if (line.length > 0) {
        void this.handleSocketLine(socket, line);
      }

      index = buffer.indexOf("\n");
    }

    this.socketBuffers.set(socket, buffer);
  }

  private async handleSocketLine(socket: net.Socket, line: string): Promise<void> {
    let request: JsonRpcRequest;
    try {
      request = JSON.parse(line) as JsonRpcRequest;
    } catch {
      this.sendError(socket, null, -32700, "Invalid JSON");
      return;
    }

    if (request.jsonrpc !== "2.0" || !request.method || request.id === undefined) {
      this.sendError(socket, request.id ?? null, -32600, "Invalid request");
      return;
    }

    try {
      const result = await this.dispatch(socket, request.method, request.params ?? {});
      this.sendResult(socket, request.id, result);
    } catch (error) {
      const normalized = normalizeError(error);
      this.sendError(socket, request.id, -32000, normalized.message, {
        code: normalized.code,
        ...(normalized.details ?? {}),
      });
    }
  }

  private async dispatch(socket: net.Socket, method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case IPC_METHODS.SESSION_START:
        return { session: await this.manager.startSession(params as never) };
      case IPC_METHODS.SESSION_GET:
        return this.manager.getSession((params as { id: string }).id);
      case IPC_METHODS.SESSION_LIST:
        return this.manager.listSessions(params as never);
      case IPC_METHODS.SESSION_UPDATE:
        return this.manager.updateSession((params as { id: string; patch: never }).id, (params as { patch: never }).patch);
      case IPC_METHODS.SESSION_DELETE:
        return await this.manager.deleteSession((params as { id: string }).id);
      case IPC_METHODS.SESSION_GET_OUTPUT:
        return this.manager.getOutput(params as never);
      case IPC_METHODS.SESSION_GET_CONTEXT:
        return this.manager.getSessionContext(params as never);
      case IPC_METHODS.SESSION_GET_CONVENTIONS:
        return this.manager.getConventions((params as { id: string }).id);
      case IPC_METHODS.SESSION_GET_MEMORY_PROPOSALS:
        return this.manager.getMemoryProposals((params as { id: string }).id);
      case IPC_METHODS.SESSION_SUMMARY:
        return this.manager.getSessionSummary(params as never);
      case IPC_METHODS.SESSION_SEND_INPUT:
        return this.manager.sendInput((params as { id: string }).id, (params as { input: string }).input, (params as { clientId?: string }).clientId);
      case IPC_METHODS.SESSION_WAIT_FOR:
        return await this.manager.waitFor(params as never);
      case IPC_METHODS.SESSION_STOP:
        return this.manager.stopSession((params as { id: string; signal?: string }).id, (params as { signal?: string }).signal, (params as { clientId?: string }).clientId);
      case IPC_METHODS.SESSION_ACQUIRE:
        return this.manager.acquireSessionLease(params as never);
      case IPC_METHODS.SESSION_OBSERVE:
        return this.manager.observeSession(params as never);
      case IPC_METHODS.SESSION_RELEASE:
        return this.manager.releaseSessionLease(params as never);
      case IPC_METHODS.SESSION_SUBSCRIBE:
        return this.subscribeSocket(socket, (params as { id: string }).id);
      case IPC_METHODS.SESSION_UNSUBSCRIBE:
        return this.unsubscribeSocket(socket, (params as { id: string }).id);
      case IPC_METHODS.SYSTEM_SNAPSHOT:
        return this.manager.getSnapshot();
      case IPC_METHODS.SYSTEM_PRUNE:
        return await this.manager.pruneSessions(params as never);
      case IPC_METHODS.SYSTEM_CAPABILITIES:
        return this.manager.getCapabilities();
      case IPC_METHODS.SYSTEM_PING:
        return { ok: true };
      case IPC_METHODS.SYSTEM_GET_RESOURCES:
        return this.manager.getResources();
      case IPC_METHODS.SYSTEM_FIND_RESOURCE:
        return await this.manager.findResource((params as { port: number }).port);
      default:
        throw new Error(`Unknown method ${method}`);
    }
  }

  private subscribeSocket(socket: net.Socket, sessionId: string): { subscribed: boolean } {
    const subscriptions = this.socketSubscriptions.get(socket);
    if (!subscriptions) {
      return { subscribed: false };
    }

    if (subscriptions.has(sessionId)) {
      return { subscribed: true };
    }

    const unsubscribe = this.manager.subscribe(sessionId, (event) => this.sendSessionEvent(socket, event));
    subscriptions.set(sessionId, unsubscribe);
    return { subscribed: true };
  }

  private unsubscribeSocket(socket: net.Socket, sessionId: string): { unsubscribed: boolean } {
    const subscriptions = this.socketSubscriptions.get(socket);
    if (!subscriptions) {
      return { unsubscribed: false };
    }

    const unsubscribe = subscriptions.get(sessionId);
    if (!unsubscribe) {
      return { unsubscribed: true };
    }

    unsubscribe();
    subscriptions.delete(sessionId);
    return { unsubscribed: true };
  }

  private cleanupSocket(socket: net.Socket): void {
    const subscriptions = this.socketSubscriptions.get(socket);
    if (subscriptions) {
      for (const unsubscribe of subscriptions.values()) {
        unsubscribe();
      }
      subscriptions.clear();
    }

    this.socketBuffers.delete(socket);
    this.socketSubscriptions.delete(socket);
  }

  private sendSessionEvent(socket: net.Socket, event: SessionEvent): void {
    const payload = {
      jsonrpc: "2.0",
      method: IPC_NOTIFICATION_METHODS.SESSION_EVENT,
      params: event,
    };

    socket.write(`${JSON.stringify(payload)}\n`);
  }

  private sendResult(socket: net.Socket, id: number | string, result: unknown): void {
    socket.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id,
        result,
      })}\n`,
    );
  }

  private sendError(
    socket: net.Socket,
    id: number | string | null,
    code: number,
    message: string,
    data?: Record<string, unknown>,
  ): void {
    socket.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: {
          code,
          message,
          data,
        },
      })}\n`,
    );
  }
}
