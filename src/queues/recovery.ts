import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";
import { documentQueue, queueDocumentForProcessing } from "./document.queue";

export async function recoverPending(before = new Date(Date.now() - 30_000), stopped = () => false) {
  let cursor: string | undefined;
  while (!stopped()) {
    const batch: { id: string; userId: string; revision: number }[] = await prisma.document.findMany({
      where: { status: { in: ["pending", "processing"] }, deletedAt: null, updatedAt: { lt: before }, id: { gt: cursor } },
      select: { id: true, userId: true, revision: true }, orderBy: { id: "asc" }, take: 50,
    });
    for (const doc of batch) {
      if (stopped()) return;
      const existing = await documentQueue.getJob(doc.revision === 1 ? doc.id : doc.id + "-r" + doc.revision);
      if (!existing) {
        await queueDocumentForProcessing(doc.id, doc.userId, doc.revision);
        logger.info("queue:recovered", { documentId: doc.id });
      } else if (await existing.isFailed() || await existing.isCompleted()) {
        // A terminal job cannot make progress. Never reset its retry budget.
        await prisma.$transaction(async tx => {
          const failed = await tx.document.updateMany({
            where: { id: doc.id, revision: doc.revision, status: { in: ["pending", "processing"] }, deletedAt: null, updatedAt: { lt: before } },
            data: { status: "failed", error: "Document processing failed" },
          });
          if (failed.count) await tx.documentSource.deleteMany({ where: { documentId: doc.id } });
        });
      }
    }
    if (batch.length < 50) break;
    cursor = batch[batch.length - 1].id;
  }
}

export function startRecovery() {
  let stopping = false;
  let running: Promise<void> | undefined;
  function tick() {
    if (running) return;
    running = recoverPending(undefined, () => stopping).catch(() => {
      logger.error("queue:recovery_failed");
    }).finally(() => { running = undefined; });
  }
  tick();
  const timer = setInterval(tick, 30_000);
  timer.unref();
  return async () => {
    stopping = true;
    clearInterval(timer);
    await running;
  };
}
