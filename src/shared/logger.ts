import pino from "pino";

export const logger = pino({
  level: process.env.DEEPLATCH_LOG_LEVEL ?? "info",
  base: undefined,
  timestamp: pino.stdTimeFunctions.isoTime,
}, pino.destination(2));
