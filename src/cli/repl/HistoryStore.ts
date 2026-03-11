import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { getDataDir } from "../../shared/ipc-transport.js";

const HISTORY_LIMIT = 500;

export function getHistoryFilePath(): string {
  return path.join(getDataDir(), "repl_history");
}

export function loadHistory(): string[] {
  const filePath = getHistoryFilePath();
  if (!existsSync(filePath)) {
    return [];
  }

  return readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(-HISTORY_LIMIT);
}

export function appendHistory(entry: string): string[] {
  const normalized = entry.trim();
  if (!normalized) {
    return loadHistory();
  }

  const history = loadHistory();
  const nextHistory = history.length > 0 && history[history.length - 1] === normalized
    ? history
    : [...history, normalized].slice(-HISTORY_LIMIT);

  const filePath = getHistoryFilePath();
  mkdirSync(path.dirname(filePath), { recursive: true });
  appendFileSync(filePath, `${normalized}\n`, "utf8");
  return nextHistory;
}
