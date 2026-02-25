import { IpcServer } from "./ipc-server.js";
import { SessionManager } from "./session-manager.js";
import { logger } from "../shared/logger.js";

async function main(): Promise<void> {
  const manager = new SessionManager();
  manager.bootstrapFromDisk();
  const server = new IpcServer({ manager });

  await server.start();

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    logger.info({ signal }, "Shutting down DeepLatch daemon");
    manager.markRunningSessionsLost();
    await server.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });

  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

void main().catch((error) => {
  logger.error({ error }, "Daemon failed to start");
  process.exit(1);
});
