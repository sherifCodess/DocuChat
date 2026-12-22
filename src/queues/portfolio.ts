import { once } from "node:events";
import { cacheRedis } from "../cache/connection";
import { appEvents } from "../lib/events";
import { logger } from "../lib/logger";
import { keyPrefix } from "../lib/namespace";
import { prisma } from "../lib/prisma";
import { cleanupMemory } from "../services/memory.service";
import { escalate } from "../services/review.service";
import { reconcileInterrupted } from "./maintenance";
import { recoverPending } from "./recovery";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const cleanupKey = keyPrefix + "maintenance:last-cleanup";

async function review() {
  await escalate();
  await reconcileInterrupted();
  // Once a deadline is breached it is no longer actionable by the escalator.
  const [assignment, reservation] = await Promise.all([
    prisma.reviewQueue.findFirst({
      where: { status: { in: ["PENDING", "IN_REVIEW", "ESCALATED"] }, breachedAt: null },
      select: { id: true },
    }),
    prisma.usageLog.findFirst({
      where: { action: "ai_reserved", costUsd: 0 }, select: { id: true },
    }),
  ]);
  return !!(assignment || reservation);
}

async function cleanup(period: number) {
  // Record completion only after both idempotent cleanup queries succeed.
  // A missing marker causes a repeat, never a skipped run.
  // The cache connection has offline buffering disabled during cold start.
  if (cacheRedis.status === "connecting" || cacheRedis.status === "connect") {
    await once(cacheRedis, "ready", { signal: AbortSignal.timeout(3_000) });
  }
  if (await cacheRedis.get(cleanupKey) === String(period)) return;
  await cleanupMemory();
  await cacheRedis.set(cleanupKey, String(period), "EX", 2 * day / 1000);
}

type Tasks = { review: typeof review; cleanup: typeof cleanup; recover: typeof recoverPending };
let wake: (() => Promise<void>) | undefined;

export async function catchUpPortfolio() {
  if (!wake) throw new Error("Maintenance not running");
  await wake();
}

// Single portfolio process. The database holds pending documents, SLA deadlines
// and outstanding reservations, so losing the in-process clock is recoverable.
export function startPortfolio(tasks: Tasks = { review, cleanup, recover: recoverPending }) {
  if (wake) throw new Error("Maintenance already running");
  let stopped = false;
  let running: Promise<void> | undefined;
  let reviewAt = 0;
  let cleanupAt = 0;
  let recoverAt = 0;
  let firstRecovery = true;
  let retryAt = 0;
  const checkReview = () => { reviewAt = Math.min(reviewAt, Date.now() + 5 * minute); };
  const checkDocuments = () => { recoverAt = Math.min(recoverAt, Date.now() + 31_000); };

  async function run(now: number) {
    const tasksDue: Promise<void>[] = [];
    if (now >= reviewAt) {
      // Schedule before awaiting to retain any concurrent activity signals.
      reviewAt = now + hour;
      tasksDue.push(tasks.review().then(pending => {
        if (pending) reviewAt = Math.min(reviewAt, now + 5 * minute);
      }).catch(error => { reviewAt = 0; throw error; }));
    }
    if (now >= cleanupAt) {
      const period = Math.floor((now - 3 * hour) / day);
      tasksDue.push(tasks.cleanup(period).then(() => {
        cleanupAt = (period + 1) * day + 3 * hour;
      }));
    }
    if (now >= recoverAt) {
      // Revisit recent commits after the existing 30-second grace period.
      recoverAt = now + (firstRecovery ? 31_000 : hour);
      firstRecovery = false;
      tasksDue.push(tasks.recover(undefined, () => stopped).catch(error => {
        recoverAt = 0;
        throw error;
      }));
    }
    const results = await Promise.allSettled(tasksDue);
    if (results.some(result => result.status === "rejected")) {
      retryAt = Date.now() + 30_000;
      logger.error("portfolio:maintenance_failed");
      throw new Error("Maintenance incomplete");
    }
  }

  let timer: NodeJS.Timeout;
  const background = () => { void tick().catch(() => undefined); };
  function schedule() {
    clearTimeout(timer);
    const next = Math.min(reviewAt, cleanupAt, recoverAt);
    timer = setTimeout(background, Math.max(0, Math.max(next, retryAt) - Date.now()));
    timer.unref();
  }
  function tick(): Promise<void> {
    if (running) return running;
    const now = Date.now();
    if (now < retryAt) return Promise.reject(new Error("Maintenance retry pending"));
    if (now < Math.min(reviewAt, cleanupAt, recoverAt)) return Promise.resolve();
    running = run(now).finally(() => {
      running = undefined;
      if (!stopped) schedule();
    });
    return running;
  }
  const activity = () => { checkReview(); if (!running) schedule(); };
  const document = () => { checkDocuments(); if (!running) schedule(); };
  wake = tick;
  appEvents.on("ai:chat-completed", activity);
  appEvents.on("ai:zero-reserved", activity);
  appEvents.on("queue:recheck", document);
  background();

  return async () => {
    stopped = true;
    wake = undefined;
    clearTimeout(timer);
    appEvents.off("ai:chat-completed", activity);
    appEvents.off("ai:zero-reserved", activity);
    appEvents.off("queue:recheck", document);
    await running?.catch(() => undefined);
  };
}
