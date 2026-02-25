import { afterEach, describe, expect, it } from "vitest";
import { getDataDir, getSocketPath } from "../../src/shared/ipc-transport.js";

const originalDataDir = process.env.DEEPLATCH_DATA_DIR;
const originalSocketPath = process.env.DEEPLATCH_SOCKET_PATH;

describe.sequential("ipc transport path resolution", () => {
  afterEach(() => {
    if (originalDataDir === undefined) {
      delete process.env.DEEPLATCH_DATA_DIR;
    } else {
      process.env.DEEPLATCH_DATA_DIR = originalDataDir;
    }

    if (originalSocketPath === undefined) {
      delete process.env.DEEPLATCH_SOCKET_PATH;
    } else {
      process.env.DEEPLATCH_SOCKET_PATH = originalSocketPath;
    }
  });

  it("uses DEEPLATCH_DATA_DIR when provided", () => {
    process.env.DEEPLATCH_DATA_DIR = "/tmp/deeplatch-test-data-dir";
    expect(getDataDir()).toBe("/tmp/deeplatch-test-data-dir");
  });

  it("uses DEEPLATCH_SOCKET_PATH when provided", () => {
    process.env.DEEPLATCH_SOCKET_PATH = "custom-socket-path";
    expect(getSocketPath()).toBe("custom-socket-path");
  });

  it("falls back to platform default socket path", () => {
    delete process.env.DEEPLATCH_DATA_DIR;
    delete process.env.DEEPLATCH_SOCKET_PATH;

    const socketPath = getSocketPath();
    if (process.platform === "win32") {
      expect(socketPath.startsWith("\\\\?\\pipe\\")).toBe(true);
    } else {
      expect(socketPath.endsWith("/daemon.sock")).toBe(true);
    }
  });
});
