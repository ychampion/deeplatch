import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { DATA_DIR_NAME } from "./constants.js";

const DATA_DIR_ENV = "DEEPLATCH_DATA_DIR";
const SOCKET_PATH_ENV = "DEEPLATCH_SOCKET_PATH";

export function getDataDir(): string {
  const envDir = process.env[DATA_DIR_ENV];
  if (envDir && envDir.trim().length > 0) {
    return envDir;
  }

  return path.join(homedir(), DATA_DIR_NAME);
}

export async function ensureDataDir(): Promise<string> {
  const dir = getDataDir();
  await mkdir(dir, { recursive: true });
  return dir;
}

export function getSocketPath(): string {
  const envSocketPath = process.env[SOCKET_PATH_ENV];
  if (envSocketPath && envSocketPath.trim().length > 0) {
    return envSocketPath;
  }

  if (process.platform === "win32") {
    return "\\\\?\\pipe\\deeplatch";
  }

  return path.join(getDataDir(), "daemon.sock");
}

export async function removeSocketIfPresent(socketPath: string): Promise<void> {
  if (process.platform === "win32") {
    return;
  }

  await rm(socketPath, { force: true });
}
