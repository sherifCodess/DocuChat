import type { Prisma } from "@prisma/client";
import type { Upload } from "../middleware/upload";
import { createHash } from "node:crypto";
import { invalidateDocument } from "../events/cache.events";
import { prisma } from "../lib/prisma";
import { appEvents } from "../lib/events";
import { logger } from "../lib/logger";
import { AppError, NotFoundError } from "../lib/errors";
import { DOC_EVENTS } from "../events/document.events";
import { queueDocumentForProcessing, documentQueue } from "../queues/document.queue";
import { getUserPermissions } from "./user.service";
import { cacheDel, cacheGetOrSet } from "../cache/cache";
import { CACHE_TTL } from "../cache/ttl";

export async function createDocument(
  userId: string,
  data: { title: string; content: string },
  key?: string,
  file?: Upload,
  synthetic = false,
) {
  const sourceHash = createHash("sha256").update(file?.bytes ?? data.content).digest("hex");
  const sourceFormat = file?.format ?? "text";
  const id = uploadId(userId, key);
  // Create the document with pending status
  let replay = false;
  const doc = await prisma.document.create({
    omit: { sourceHash: true },
    data: {
      id, userId, sourceHash, sourceFormat, synthetic,
      source: file ? { create: { bytes: new Uint8Array(file.bytes) } } : undefined,
      title: data.title,
      filename: file?.filename ?? data.title.toLowerCase().replace(/\s+/g, "-"),
      content: data.content,
      status: "pending",
    },
  }).catch(async error => {
    if (!id || error.code !== "P2002") throw error;
    const prior = await prisma.document.findFirst({
      where: { id, userId, deletedAt: null, sourceHash, sourceFormat, title: data.title }, omit: { sourceHash: true },
    });
    if (!prior) {
      throw new AppError("Idempotency key already used", 409, "IDEMPOTENCY_CONFLICT");
    }
    replay = true;
    return prior;
  });
  if (replay) return { document: doc, jobId: doc.id };

  // Queue for background processing
  let jobId;
  try {
    jobId = await queueDocumentForProcessing(doc.id, userId);
  } catch {
    // A lost Redis reply is ambiguous. Reconcile using the persisted ID, never
    // insert a second job or claim that Redis definitely accepted the work.
    logger.error("queue:submission_unconfirmed", { documentId: doc.id });
    throw new AppError("Document saved, processing pending", 503, "QUEUE_UNAVAILABLE", {
      documentId: doc.id,
    });
  }
  logger.info("document:queued", { documentId: doc.id, jobId });

  appEvents.emit(DOC_EVENTS.CREATED, {
    userId,
    documentId: doc.id,
    title: doc.title,
  });

  // The route answers 202 Accepted: the document exists but isn't ready yet
  return { document: doc, jobId };
}

// User-scoped deterministic UUIDv8 keeps retries safe across Redis outages.
export function uploadId(userId: string, key?: string) {
  if (key === undefined) return;
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(key)) {
    throw new AppError("Invalid idempotency key", 400, "INVALID_IDEMPOTENCY_KEY");
  }
  const hex = createHash("sha256").update(JSON.stringify([userId, key])).digest("hex");
  return [hex.slice(0,8), hex.slice(8,12), "8"+hex.slice(13,16), "a"+hex.slice(17,20), hex.slice(20,32)].join("-");
}

interface ListDocumentsOptions {
  page: number;
  limit: number;
  status?: string;
  search?: string;
  sortBy?: "createdAt" | "title" | "chunkCount";
  sortOrder?: "asc" | "desc";
}

export async function listDocuments(
  userId: string,
  options: ListDocumentsOptions,
) {
  const {
    page,
    limit,
    status,
    search,
    sortBy = "createdAt",
    sortOrder = "desc",
  } = options;

  // Build the where clause dynamically
  const where: Prisma.DocumentWhereInput = {
    userId,
    deletedAt: null, // Soft delete filter
  };
  if (status) where.status = status;
  if (search) where.title = { contains: search.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" };

  // id is a tie-breaker so pages are stable when the sort values are equal.
  const orderBy: Prisma.DocumentOrderByWithRelationInput[] = [
    sortBy === "title"
      ? { title: sortOrder }
      : sortBy === "chunkCount"
        ? { chunkCount: sortOrder }
        : { createdAt: sortOrder },
    { id: "asc" },
  ];

  const [documents, total] = await Promise.all([
    prisma.document.findMany({
      where,
      orderBy,
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        title: true,
        filename: true,
        status: true,
        chunkCount: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    prisma.document.count({ where }),
  ]);

  return {
    data: documents,
    meta: { page, limit, total },
  };
}

// Not-yours and not-found look identical on purpose: a 403 would confirm the document exists.
export async function getDocument(userId: string, id: string) {
  // Keep content out of Redis. This projection is also the live deletion
  // and version guard for a cached representation.
  const active = await prisma.document.findFirst({
    where: { id, deletedAt: null },
    select: { userId: true, updatedAt: true, status: true },
  });
  if (!active) {
    await cacheDel("doc:" + id);
    throw new NotFoundError("Document not found");
  }
  // Resource ownership: you only see your own documents, except admins.
  if (active.userId !== userId) {
    const permissions = await getUserPermissions(userId);
    if (!permissions.has("users:manage")) {
      throw new NotFoundError("Document not found");
    }
  }
  const load = () => prisma.document.findFirst({
    where: { id, deletedAt: null },
    omit: { content: true, error: true, sourceHash: true },
  });
  const metadata = await cacheGetOrSet("doc:" + id, CACHE_TTL.DOCUMENT_METADATA, load);
  if (!metadata) throw new NotFoundError("Document not found");
  if (metadata.userId !== active.userId || "content" in metadata ||
      +new Date(metadata.updatedAt) !== +active.updatedAt || metadata.status !== active.status) {
    await cacheDel("doc:" + id);
    const fresh = await prisma.document.findFirst({ where: { id, userId: active.userId, deletedAt: null }, omit: { sourceHash: true } });
    if (!fresh) throw new NotFoundError("Document not found");
    return { ...fresh, error: fresh.error ? "Document processing failed" : null };
  }
  const body = await prisma.document.findFirst({
    where: { id, userId: active.userId, deletedAt: null, updatedAt: active.updatedAt },
    select: { content: true, error: true },
  });
  if (!body) throw new NotFoundError("Document not found");
  return { ...metadata, content: body.content, error: body.error ? "Document processing failed" : null };
}

// Soft delete. The route requires documents:delete (admin only), so there is no ownership check.
export async function deleteDocument(documentId: string, deletedBy: string) {
  const doc = await prisma.document.findFirst({
    where: { id: documentId, deletedAt: null },
  });
  if (!doc) {
    throw new NotFoundError("Document not found");
  }

  // The deletedAt condition makes sure only one of two simultaneous deletes wins.
  const result = await prisma.$transaction(async tx => {
    const changed = await tx.document.updateMany({
      where: { id: documentId, deletedAt: null },
      data: { deletedAt: new Date(), deletedBy, indexedProfile: null, revision: { increment: 1 } },
    });
    if (changed.count) await tx.documentSource.deleteMany({ where: { documentId } });
    return changed;
  });
  if (result.count === 0) {
    throw new NotFoundError("Document not found");
  }

  // Invalidate metadata after the database confirms the soft delete.
  await invalidateDocument(documentId);

  appEvents.emit(DOC_EVENTS.DELETED, {
    deletedBy,
    documentId,
    title: doc.title,
  });
}

// Owner only (the doc's rule). Status and error come from the database;
// progress comes from the job while it is waiting or running, otherwise null.
export async function getProcessingStatus(userId: string, id: string) {
  const doc = await prisma.document.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, status: true, error: true, userId: true, indexedProfile: true, revision: true, resumeAt: true },
  });
  if (!doc || doc.userId !== userId) {
    throw new NotFoundError("Document not found");
  }

  // Try to find the active job for this document
  const job = await documentQueue.getJob(doc.revision === 1 ? id : id + "-r" + doc.revision);
  const state = job && job.data.documentId === id ? await job.getState() : undefined;
  return {
    status: doc.status,
    indexed: doc.indexedProfile !== null,
    ...(doc.status === "pending" && doc.resumeAt ? { resumeAt: doc.resumeAt } : {}),
    error: doc.error ? "Document processing failed" : null,
    progress: state === "active" || state === "waiting" ? job!.progress : null,
  };
}
