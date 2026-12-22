import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

// These tests use the REAL queue, worker and Redis (every other test file uses fakes).
// Redis must be running (docker start redis) and no other worker may be attached: stop `npm run dev`.
vi.unmock("../../src/queues/connection");
vi.unmock("../../src/queues/document.queue");
vi.unmock("../../src/queues/dead-letter.queue");
vi.unmock("../../src/queues/document.worker");
vi.unmock("../../src/config/bull-board");

// Simulated failure for the retry tests: any document containing the marker makes chunking throw.
vi.mock("../../src/lib/chunker", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/chunker")>();
  return {
    ...actual,
    chunkDocument: (text: string) => {
      if (text.includes("__FAIL__")) throw new Error("simulated failure");
      return actual.chunkDocument(text);
    },
  };
});

import { routes } from "../../src/ai/routes";
import { QuotaError } from "../../src/ai/quota";
import { Job } from "bullmq";
import { prisma } from "../../src/lib/prisma";
import { producerConnection, redisConnection } from "../../src/queues/connection";
import { documentQueue, queueDocumentForProcessing } from "../../src/queues/document.queue";
import { deadLetterQueue } from "../../src/queues/dead-letter.queue";
import { recoverPending } from "../../src/queues/recovery";
import { requestContext } from "../../src/lib/requestContext";
import { worker } from "../../src/queues/document.worker";
import express from "express";
import request from "supertest";
import { bullBoardAdapter } from "../../src/config/bull-board";
import { resetDatabase, createTestUser } from "../helpers/setup";

let userId: string;

async function waitFor<T>(
  check: () => Promise<T | null | undefined | false>,
  timeoutMs = 20000,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Timed out waiting for the condition");
}

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

const createDoc = (title: string, content: string, extra: object = {}) =>
  prisma.document.create({ data: { userId, title, filename: title, content, ...extra } });

// Re-read the job once it is completed: a copy read earlier can still show the old progress and no return value.
const jobCompleted = (jobId: string) =>
  waitFor(async () => {
    const job = await documentQueue.getJob(jobId);
    if (!job || !(await job.isCompleted())) return null;
    return (await documentQueue.getJob(jobId)) ?? null;
  });

const deadLetterFor = (documentId: string) =>
  waitFor(async () => {
    const jobs = await deadLetterQueue.getJobs(["waiting"]);
    return jobs.find((j) => j.data.data?.documentId === documentId) ?? null;
  });

const quickRetries = { attempts: 3, backoff: { type: "fixed" as const, delay: 50 } };

beforeAll(async () => {
  await documentQueue.waitUntilReady();
  await worker.waitUntilReady();
  const workers = await documentQueue.getWorkers();
  if (workers.length > 1) {
    throw new Error(
      "Another worker is attached to the document-processing queue. Is `npm run dev` running? Stop it before running the queue tests.",
    );
  }
});

beforeEach(async () => {
  await resetDatabase();
  userId = (await createTestUser({ email: "queue@example.com" })).id;
});

afterAll(async () => {
  await worker.close();
  await documentQueue.close();
  await deadLetterQueue.close();
  await Promise.all([redisConnection.quit(), producerConnection.quit()]);
});

describe("document processing worker (real Redis)", () => {
  it("persists partial vectors and resumes a quota-delayed revision exactly once",async()=>{
    const doc=await createDoc("Quota",words(2200));
    const processed:string[]=[];
    let requests=0;
    routes.embedding=[{name:"fake",profile:"gemini-test",inputPerMillion:0,outputPerMillion:0,
      upperBound:()=>({input:3000,output:0}),execute:async req=>{
        if(++requests===2) throw new QuotaError(1000);
        processed.push(...req.texts!);
        return {embeddings:req.texts!.map((_,index)=>({index,vector:[1,...Array(1535).fill(0)]})),
          usage:{input:20,output:0}};
      }}];
    try {
      await queueDocumentForProcessing(doc.id,userId);
      const paused=await waitFor(async()=>{
        const d=await prisma.document.findUniqueOrThrow({where:{id:doc.id}});
        return d.resumeAt && d;
      });
      expect(paused.status).toBe("pending");
      const saved=await prisma.$queryRaw<{id:string}[]>`SELECT id FROM "Chunk"
        WHERE "documentId"=${doc.id} AND embedding IS NOT NULL`;
      expect(saved).toHaveLength(4);
      await recoverPending(new Date(Date.now()+1000));
      const finished=await jobCompleted(doc.id);
      expect(finished.attemptsMade).toBe(1);
      const chunks=await prisma.chunk.findMany({where:{documentId:doc.id},orderBy:{index:"asc"}});
      expect(chunks.map(c=>c.content)).toEqual(processed);
      expect(chunks.map(c=>c.id)).toEqual(expect.arrayContaining(saved.map(r=>r.id)));
      expect(await prisma.usageLog.count({where:{action:"document_ingested",userId}})).toBe(1);
    } finally {delete routes.embedding;}
  },30000);
  it("recovers stranded documents once and skips deleted ones", async () => {
    const doc = await createDoc("Stranded", words(720));
    const deleted = await createDoc("Removed", words(30), { deletedAt: new Date() });
    const cutoff = new Date(Date.now() + 1000);
    await Promise.all([recoverPending(cutoff), recoverPending(cutoff)]);
    const completed = await jobCompleted(doc.id);
    expect(completed.id).toBe(doc.id);
    expect(await prisma.chunk.count({ where: { documentId: doc.id } })).toBe(4);
    expect(await documentQueue.getJob(deleted.id)).toBeFalsy();
  }, 30000);

  it("reclaims processing rows after job loss without replacing a live job", async () => {
    const doc = await createDoc("Interrupted", words(80), { status: "processing" });
    const live = await createDoc("Waiting", words(20), { status: "processing" });
    const delayed = await documentQueue.add("process-document", { documentId: live.id, userId },
      { jobId: live.id, delay: 60000 });
    try {
      await recoverPending(new Date(Date.now() + 1000));
      expect((await jobCompleted(doc.id)).id).toBe(doc.id);
      expect(await delayed.getState()).toBe("delayed");
      expect(await prisma.chunk.count({ where: { documentId: doc.id } })).toBeGreaterThan(0);
    } finally { await delayed.remove(); }
  }, 30000);

  it("carries the request ID through job delivery", async () => {
    const doc = await createDoc("Trace", "body");
    await requestContext.run("trace-queue", () => queueDocumentForProcessing(doc.id, userId));
    expect((await jobCompleted(doc.id)).data.correlationId).toBe("trace-queue");
  }, 30000);

  it("turns a pending document into a ready one with chunks, using the queue's retry settings", async () => {
    const doc = await createDoc("Long document", words(1200));
    expect(doc.status).toBe("pending");

    const jobId = (await queueDocumentForProcessing(doc.id, userId))!;
    const job = await jobCompleted(jobId);

    const after = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    expect(after.status).toBe("ready");
    expect(after.chunkCount).toBe(6);

    const chunks = await prisma.chunk.findMany({ where: { documentId: doc.id }, orderBy: { index: "asc" } });
    expect(chunks.map((c) => c.index)).toEqual([0, 1, 2, 3, 4, 5]);
    for (const c of chunks) {
      expect(c.tokenCount).toBe(Math.ceil(c.content.length / 4));
      expect(c.tokenCount).toBeLessThanOrEqual(500);
      expect(c.content).toBe(doc.content.slice(c.startChar!, c.endChar!));
    }
    expect(job.returnvalue).toEqual({ success: true, chunks: 6, durationMs: expect.any(Number) });
    expect(job.progress).toBe(100);
    expect(job.opts.attempts).toBe(3);
    expect(job.opts.backoff).toEqual({ type: "exponential", delay: 2000 });
  }, 30000);

  it("is idempotent: processing the same document twice leaves one set of chunks", async () => {
    const doc = await createDoc("Twice", words(700));
    await jobCompleted((await queueDocumentForProcessing(doc.id, userId))!);
    await jobCompleted((await queueDocumentForProcessing(doc.id, userId))!);

    expect(await prisma.chunk.count({ where: { documentId: doc.id } })).toBe(3);
    const after = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    expect(after.chunkCount).toBe(3);
    expect(after.status).toBe("ready");
  }, 30000);

  it("retries a failing job, marks the document failed only on the last attempt, then dead-letters it", async () => {
    const doc = await createDoc("Broken", "__FAIL__ this document cannot be chunked");

    const statuses: string[] = [];
    const record = async (job: any) => {
      if (job?.data.documentId !== doc.id) return;
      const row = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
      statuses.push(row.status);
    };
    worker.on("failed", record);

    try {
      await documentQueue.add(
        "process-document",
        { documentId: doc.id, userId, queuedAt: Date.now() },
        quickRetries,
      );
      const dlq = await deadLetterFor(doc.id);

      // Attempts 1 and 2 leave the document processing, only attempt 3 marks it failed
      expect(statuses).toEqual(["processing", "processing", "failed"]);
      const after = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
      expect(after.status).toBe("failed");
      expect(after.error).toBe("Document processing failed");
      expect(await prisma.chunk.count({ where: { documentId: doc.id } })).toBe(0);

      expect(dlq.data).toMatchObject({
        originalQueue: "document-processing",
        error: "Document processing failed",
        failureType: "Error",
        attempts: 3,
        data: { documentId: doc.id },
      });
      await dlq.remove();
    } finally {
      worker.off("failed", record);
    }
  }, 30000);

  it("rolls back new chunks if an admin deletes the document after splitting", async () => {
    const doc = await createDoc("During processing", words(700));
    const original = Job.prototype.updateProgress;
    const progress = vi.spyOn(Job.prototype, "updateProgress").mockImplementation(
      async function (this: Job, value) {
        if (this.data.documentId === doc.id && value === 30) {
          await prisma.document.update({ where: { id: doc.id }, data: { deletedAt: new Date() } });
        }
        await original.call(this, value);
      },
    );
    try {
      await documentQueue.add("process-document", { documentId: doc.id, userId }, { attempts: 1 });
      const dlq = await deadLetterFor(doc.id);
      const after = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
      expect(after.deletedAt).not.toBeNull();
      expect(after.status).not.toBe("ready");
      expect(await prisma.chunk.count({ where: { documentId: doc.id } })).toBe(0);
      await dlq.remove();
    } finally { progress.mockRestore(); }
  }, 30000);

  it("never processes a soft-deleted document", async () => {
    const doc = await createDoc("Deleted", words(100), { deletedAt: new Date() });

    await documentQueue.add(
      "process-document",
      { documentId: doc.id, userId, queuedAt: Date.now() },
      { attempts: 2, backoff: { type: "fixed", delay: 50 } },
    );
    const dlq = await deadLetterFor(doc.id);

    const after = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    expect(after.status).toBe("pending");
    expect(await prisma.chunk.count({ where: { documentId: doc.id } })).toBe(0);
    await dlq.remove();
  }, 30000);
});

describe("Bull Board (real queues)", () => {
  it("serves the dashboard with the real queues attached", async () => {
    const board = express();
    board.use("/admin/queues", bullBoardAdapter.getRouter());
    const res = await request(board).get("/admin/queues");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
  });
});
