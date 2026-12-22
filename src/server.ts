import { disconnectLedger } from "./ai/ledger";
import app from "./app";
import { maintenance } from "./queues/maintenance";
import { config } from "./lib/config";
import { logger } from "./lib/logger";
import { prisma } from "./lib/prisma";
import { cacheRedis } from "./cache/connection";
import { redisConnection, producerConnection } from "./queues/connection";
import { worker } from "./queues/document.worker";
import { documentQueue } from "./queues/document.queue";
import { deadLetterQueue } from "./queues/dead-letter.queue";
import { startRecovery } from "./queues/recovery";
import { startPortfolio } from "./queues/portfolio";

export const server = app.listen({ port: config.PORT, host: process.env.TEST_NAMESPACE ? "127.0.0.1" : undefined }, () => {
  logger.info("server:started", { port: config.PORT, environment: config.NODE_ENV, profile: config.DEPLOYMENT_PROFILE });
});
const stopMaintenance=maintenance();
const stopRecovery = config.DEPLOYMENT_PROFILE === "portfolio" ? startPortfolio() : startRecovery();
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  const deadline = setTimeout(() => {
    logger.error("server:shutdown_timeout");
    process.exit(1);
  }, 30_000);
  deadline.unref();
  try {
    await Promise.all([
      new Promise<void>(resolve => server.close(() => resolve())),
      stopRecovery(),
    ]);
    await Promise.all([worker.close(),stopMaintenance()]);
    await Promise.all([documentQueue.close(), deadLetterQueue.close()]);
    await prisma.$disconnect();
    logger.info("server:stopped");
  } catch {
    process.exitCode = 1;
    logger.error("server:shutdown_failed");
  } finally {
    disconnectLedger();
    for (const connection of [redisConnection, producerConnection, cacheRedis]) connection.disconnect();
  }
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
