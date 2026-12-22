import { queuePrefix } from "../lib/namespace";
import { activeJobs, documents } from "../lib/metrics";
import { requestContext } from "../lib/requestContext";
import { QuotaError } from "../ai/quota";
import { AppError } from "../lib/errors";
import { mayIndex } from "../ai/access";
import { Worker, Job, DelayedError } from "bullmq";
import { redisConnection, workerTiming } from "./connection";
import { deadLetterQueue } from "./dead-letter.queue";
import { prisma } from "../lib/prisma";
import { appEvents } from "../lib/events";
import { logger } from "../lib/logger";
import { chunkDocument } from "../lib/chunker";
import { extractText } from "../lib/documentExtractor";
import { embed, profile } from "../services/embedding.service";
import { ingestionTime, chunkCounts } from "../lib/metrics";
import { randomUUID } from "node:crypto";
import { DOC_EVENTS } from "../events/document.events";
import { cacheDel } from "../cache/cache";

const worker = new Worker(
  "document-processing",
  async (job: Job) => requestContext.run(job.data.correlationId ?? String(job.id), async () => {
    activeJobs.inc({ queue: job.queueName });
    try {
      return await processDocument(job);
    } finally {
      activeJobs.dec({ queue: job.queueName });
    }
  }),
  { prefix: queuePrefix, connection: redisConnection, concurrency: 1, ...workerTiming },
);

async function processDocument(job: Job) {
  const { documentId, userId } = job.data;
  logger.info("queue:job_started", {
    jobId: job.id,
    documentId,
    attempt: job.attemptsMade + 1,
  });

  const revision = job.data.revision ?? 1;
  const where = { id: documentId, userId, revision, deletedAt: null };
  const started = Date.now();
  let claimedAt: Date | undefined;
  try {
    const doc = await prisma.document.findFirstOrThrow({ where, include: { source: true } });
    if (doc.status === "ready") return { success: true, chunks: doc.chunkCount, duplicate: true };
    if (doc.resumeAt && doc.resumeAt.getTime()>Date.now()) {
      await job.moveToDelayed(doc.resumeAt.getTime(),job.token);
      throw new DelayedError();
    }
    const space = mayIndex(userId,doc.synthetic) ? profile() : undefined;
    const claim = await prisma.document.update({
      where: { ...where, updatedAt: doc.updatedAt, status: { not: "ready" } },
      data: { status: "processing", error: null, resumeAt:null, pendingProfile:space??null, updatedAt: new Date(Math.max(Date.now(), doc.updatedAt.getTime()+1)) },
    });
    claimedAt = claim.updatedAt;
    await cacheDel("doc:" + documentId);
    await job.updateProgress(5);
    const { text, pages } = doc.source ? await extractText(doc.sourceFormat, doc.source.bytes)
      : { text: doc.content, pages: [] as number[] };
    await job.updateProgress(15);
    const chunks = chunkDocument(text);
    if (!chunks.length) throw new Error("No text");
    await job.updateProgress(30);
    const fence = { ...where, status: "processing", updatedAt: claim.updatedAt };
    const stored = await prisma.$transaction(async tx => {
      // Hold the parent lock until the whole chunk set is replaced.
      await tx.$queryRaw`SELECT id FROM "Document" WHERE id = ${documentId} FOR UPDATE`;
      await tx.document.findFirstOrThrow({ where: fence, select: { id: true } });
      if (space && doc.pendingProfile === space) {
        const saved = await tx.chunk.findMany({where:{documentId,revision},orderBy:{index:"asc"},
          select:{id:true,index:true,content:true}});
        if (saved.length===chunks.length && saved.every((c,i)=>c.index===chunks[i].index && c.content===chunks[i].text)) {
          return tx.$queryRaw<{id:string;index:number}[]>`SELECT id,index FROM "Chunk"
            WHERE "documentId"=${documentId} AND revision=${revision} AND embedding IS NULL ORDER BY index`;
        }
      }
      await tx.chunk.deleteMany({ where: { documentId } });
      return tx.chunk.createManyAndReturn({
        data: chunks.map(c => ({ documentId, revision, index: c.index, content: c.text,
          tokenCount: c.tokenEstimate, startChar: c.startChar, endChar: c.endChar,
          page: pages.length ? pages.filter(offset => offset <= c.startChar).length : null })),
        select: { id: true, index: true },
      });
    });
    await job.updateProgress(50);
    if(space) {
      const width=space.startsWith("gemini-") ? 4 : 100;
      for(let i=0;i<stored.length;i+=width){
        const batch=stored.slice(i,i+width);
        await prisma.document.findFirstOrThrow({where:fence,select:{id:true}});
        const vectors=await embed({userId,correlationId:requestContext.getStore()??randomUUID()},
          batch.map(c=>chunks[c.index].text),documentId,"RETRIEVAL_DOCUMENT");
        const rows=batch.map((c,j)=>({id:c.id,embedding:JSON.stringify(vectors[j])}));
        await prisma.$transaction(async tx=>{
          await tx.$queryRaw`SELECT id FROM "Document" WHERE id = ${documentId} FOR UPDATE`;
          await tx.document.findFirstOrThrow({where:fence,select:{id:true}});
          const count=await tx.$executeRaw`UPDATE "Chunk" AS c SET embedding=v.embedding::vector
            FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS v(id text,embedding text)
            WHERE c.id=v.id AND c."documentId"=${documentId} AND c.revision=${revision} AND c.embedding IS NULL`;
          if(count!==rows.length) throw new Error("Chunk revision changed");
        });
        await job.updateProgress(50+Math.floor(35*(i+batch.length)/stored.length));
      }
    }
    await prisma.$transaction(async tx => {
      await tx.document.update({ where: fence, data: { content: text, pageCount: pages.length || null,
        indexedProfile: space ?? null, pendingProfile:null, status: "ready", chunkCount: chunks.length, error: null } });
      await tx.documentSource.deleteMany({ where: { documentId } });
      await tx.usageLog.create({ data: { userId, action: "document_ingested", costUsd: 0, tokens: 0,
        metadata: JSON.stringify({ documentId, revision, format: doc.sourceFormat, chunkCount: chunks.length,
          pageCount: pages.length, durationMs: Date.now()-started }) } });
    }, { timeout: 30000 });
    await cacheDel("doc:" + documentId);
    const durationMs = Date.now() - started;
    ingestionTime.observe({ format: doc.sourceFormat }, durationMs / 1000);
    chunkCounts.observe(chunks.length);
    appEvents.emit(DOC_EVENTS.PROCESSED, { documentId, userId, chunkCount: chunks.length, durationMs });
    await job.updateProgress(95);
    await job.updateProgress(100);
    return { success: true, chunks: chunks.length, durationMs };
  } catch (error) {
    if(error instanceof DelayedError) throw error;
    if (claimedAt && (error instanceof QuotaError || error instanceof AppError &&
        ["QUOTA_UNAVAILABLE","AI_UNAVAILABLE","BUDGET_EXHAUSTED"].includes(error.code))) {
      const resumeAt=new Date(Date.now()+(error instanceof QuotaError ? error.waitMs : 60000)+1000);
      const pending=await prisma.document.updateMany({where:{...where,status:"processing",updatedAt:claimedAt},
        data:{status:"pending",resumeAt}});
      if(pending.count){
        await cacheDel("doc:"+documentId);
        await job.moveToDelayed(resumeAt.getTime(),job.token);
        throw new DelayedError();
      }
    }
    if (claimedAt && job.attemptsMade >= (job.opts.attempts ?? 3) - 1) {
      await prisma.$transaction(async tx => {
        const failed = await tx.document.updateMany({ where: { ...where, status: "processing", updatedAt: claimedAt },
          data: { status: "failed", error: "Document processing failed" } });
        if (failed.count) await tx.documentSource.deleteMany({ where: { documentId } });
      });
      await cacheDel("doc:" + documentId);
    }
    // BullMQ stores error strings in Redis. Never include document bytes or SQL.
    throw new Error("Document processing failed");
  }
}

// Event listeners for logging
worker.on("completed", (job) => {
  if (!job.returnvalue?.duplicate) documents.inc({ status: "success" });
  logger.info("queue:job_completed", {
    correlationId: job.data.correlationId,
    jobId: job.id,
    chunks: job.returnvalue?.chunks,
  });
});

worker.on("failed", async (job, error) => {
  appEvents.emit("queue:recheck");
  logger.error("queue:job_failed", {
    jobId: job?.id,
    correlationId: job?.data.correlationId,
    attempt: job?.attemptsMade,
    failureType: error.name,
  });
  if (!job) return;

  // Check if all attempts exhausted
  if (job.attemptsMade >= (job.opts.attempts ?? 3)) {
    documents.inc({ status: "failed" });
    logger.error("queue:job_dead_lettered", {
      correlationId: job.data.correlationId,
      jobId: job.id,
    });
    try {
      await deadLetterQueue.add("failed-document", {
        originalJobId: job.id,
        originalQueue: "document-processing",
        data: job.data,
        error: "Document processing failed",
        failureType: error.name,
        failedAt: new Date().toISOString(),
        attempts: job.attemptsMade,
      });
    } catch {
      logger.error("queue:dead_letter_failed", {
        jobId: job.id,
        correlationId: job.data.correlationId,
        error: "Dead-letter queue unavailable",
      });
    }
  }
});

worker.on("error", () => {
  logger.error("queue:worker_error", {
    error: "Document worker unavailable",
  });
});

export { worker };
