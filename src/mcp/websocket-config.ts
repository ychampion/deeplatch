import { readFileSync } from "node:fs";
import path from "node:path";
import { getDataDir } from "../shared/ipc-transport.js";

export interface DeepLatchWebSocketConfig {
  host: string;
  port: number;
  path: string;
}

const DEFAULT_WEBSOCKET_CONFIG: DeepLatchWebSocketConfig = {
  host: "127.0.0.1",
  port: 8765,
  path: "/mcp",
};

function normalizeHost(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizePort(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 65_535) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65_535) {
      return parsed;
    }
  }

  return undefined;
}

function normalizePath(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function readConfigFile(): Partial<DeepLatchWebSocketConfig> {
  try {
    const raw = readFileSync(path.join(getDataDir(), "config.json"), "utf8");
    const parsed = JSON.parse(raw) as { websocket?: Record<string, unknown> };
    const websocket = parsed.websocket ?? {};

    return {
      host: normalizeHost(websocket.host),
      port: normalizePort(websocket.port),
      path: normalizePath(websocket.path),
    };
  } catch {
    return {};
  }
}

export function resolveWebSocketConfig(): DeepLatchWebSocketConfig {
  const fileConfig = readConfigFile();

  return {
    host: normalizeHost(process.env.DEEPLATCH_WS_HOST) ?? fileConfig.host ?? DEFAULT_WEBSOCKET_CONFIG.host,
    port: normalizePort(process.env.DEEPLATCH_WS_PORT) ?? fileConfig.port ?? DEFAULT_WEBSOCKET_CONFIG.port,
    path: normalizePath(process.env.DEEPLATCH_WS_PATH) ?? fileConfig.path ?? DEFAULT_WEBSOCKET_CONFIG.path,
  };
}
