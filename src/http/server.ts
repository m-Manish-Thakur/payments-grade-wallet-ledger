import { env } from "../config/env";
import { closePool } from "../db/pool";
import { logger } from "../lib/logger";
import { app } from "./app";

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, "wallet api listening");
});

function shutdown(signal: string): void {
  logger.info({ signal }, "api shutting down");
  server.close(() => {
    void closePool().finally(() => process.exit(0));
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
