import { randomUUID } from "node:crypto";
import { requestContext } from "../lib/requestContext";
import { appEvents } from "../lib/events";
import { config } from "../lib/config";
import { buildContext } from "./memory.service";
import { computePriority } from "./review.service";
import { live, routes } from "../ai/routes";
import { answerQuestion, refusal } from "./rag.service";
import { prisma } from "../lib/prisma";
import { AppError, NotFoundError } from "../lib/errors";
import { cacheDelPattern, cacheGetOrSet } from "../cache/cache";
import { CACHE_TTL } from "../cache/ttl";

import { getUserPermissions } from "./user.service";
import { requireDemo } from "../ai/access";

const DEFAULT_TITLE = "New conversation";

// Day 4: 422 means valid JSON that breaks a business rule (e.g. the referenced document doesn't exist).
const documentNotFound = () =>
  new AppError("Document not found", 422, "UNPROCESSABLE_ENTITY");

export async function listConversations(
  userId: string,
  options: { page: number; limit: number },
) {
  const { page, limit } = options;
  const cacheKey = `conversations:${userId}:${page}:${limit}`;

  const pageData = await cacheGetOrSet(cacheKey, CACHE_TTL.CONVERSATION_LIST, async () => {
    // The list and the count run in parallel. The latest message comes in the same query: no N+1.
    const [conversations, total] = await Promise.all([
    prisma.conversation.findMany({
      where: { userId },
      orderBy: { updatedAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        messages: {
          // id breaks ties between messages created in the same millisecond
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 1, // Only the latest message
          select: {
            content: true,
            role: true,
            createdAt: true,
          },
        },
        _count: {
          select: { messages: true },
        },
      },
    }),
    prisma.conversation.count({ where: { userId } }),
  ]);

    return {
      data: conversations.map((conv) => ({
        id: conv.id,
        documentId: conv.documentId,
        title: conv.title,
        messageCount: conv._count.messages,
        lastMessage: conv.messages[0] || null,
        updatedAt: conv.updatedAt,
      })),
      meta: {
        page,
        limit,
        total,
      },
    };
  });
  // Resolve current access outside the list cache, including after deletion or revocation.
  const ids=pageData.data.flatMap(row=>row.documentId?[row.documentId]:[]);
  const docs=ids.length && (await getUserPermissions(userId)).has("documents:read")
    ? await prisma.document.findMany({where:{id:{in:ids},userId,deletedAt:null},select:{id:true,title:true}}) : [];
  const titles=new Map(docs.map(d=>[d.id,d.title]));
  return {...pageData,data:pageData.data.map(row=>{
    const documentId=row.documentId && titles.has(row.documentId)?row.documentId:null;
    return {...row,documentId,documentTitle:documentId?titles.get(documentId):null};
  })};
}

export async function createConversation(
  userId: string,
  data: { title?: string; documentId?: string },
) {
  if (data.documentId) {
    // The document must exist, belong to the user and not be soft-deleted.
    const doc = await prisma.document.findFirst({
      where: { id: data.documentId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!doc) throw documentNotFound();
  }

  const conversation = await prisma.conversation.create({
    data: {
      userId,
      documentId: data.documentId,
      title: data.title?.trim() || DEFAULT_TITLE,
    },
  });

  await cacheDelPattern(`conversations:${userId}:*`);
  return conversation;
}

export async function listMessages(userId: string, conversationId: string) {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, userId },
    select: { id: true },
  });
  if (!conversation) throw new NotFoundError("Conversation not found");

  return prisma.message.findMany({
    where: { conversationId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

// Everything inside the transaction callback uses tx, never the global prisma client.
// If any step throws, the whole transaction rolls back.
export async function sendMessage(
  userId: string,
  conversationId: string,
  data: { content: string; documentId?: string },
) {
  const scope = { userId, correlationId: requestContext.getStore() ?? randomUUID() };
  let documentId = data.documentId;
  let rag: Awaited<ReturnType<typeof answerQuestion>> = {
    answer: refusal, citations: [], confidence: 0, usage: { input: 0, output: 0 }, costUsd: 0, model: null,
  };
  const enabled = !!routes.embedding?.length && !!routes.chat?.length;
  if (enabled) {
    requireDemo(userId);
    const context = await prisma.conversation.findFirst({
      where: { id: conversationId, userId },
      select: { documentId: true },
    });
    if (!context) throw new NotFoundError("Conversation not found");
    if (context.documentId && documentId && documentId !== context.documentId) throw documentNotFound();
    documentId ??= context.documentId ?? undefined;
    if (documentId && !await prisma.document.findFirst({
      where: { id: documentId, userId, deletedAt: null, status: "ready", ...(live?{synthetic:true}:{}), indexedProfile: routes.embedding![0].profile },
      select: { id: true },
    })) throw documentNotFound();
    const history = await buildContext(scope,conversationId,data.content,documentId);
    rag = await answerQuestion(scope, data.content, history, documentId);
  }

  const result = await prisma.$transaction(async tx => {
    const conversation = await tx.conversation.findFirst({
      where: { id: conversationId, userId }, select: { id: true, documentId: true },
    });
    if (!conversation) throw new NotFoundError("Conversation not found");
    if (conversation.documentId && documentId && conversation.documentId !== documentId) throw documentNotFound();
    documentId ??= conversation.documentId ?? undefined;
    const ids = new Set(rag.citations.map(c => c.documentId));
    if (documentId) ids.add(documentId);
    for (const id of [...ids].sort()) {
      const [doc] = await tx.$queryRaw<{ revision: number }[]>`
        SELECT revision FROM "Document" WHERE id = ${id} AND "userId" = ${userId}
        AND "deletedAt" IS NULL FOR SHARE`;
      if (!doc || rag.citations.some(c => c.documentId === id && c.revision !== doc.revision)) throw documentNotFound();
    }
    const userMessage = await tx.message.create({
      data: { conversationId, documentId, role: "user", content: data.content, ...(live ? {metadata:{synthetic:true}} : {}) },
    });
    await tx.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date(), messageCount:{increment:2} } });
    const { usage, costUsd, citations, confidence, model } = rag;
    const held=citations.length>0 && confidence<config.HITL_CONFIDENCE_THRESHOLD;
    const visible=held?[]:citations;
    const assistantMessage = await tx.message.create({
      data: { conversationId, documentId, role: "assistant", content: held ? "Your answer is awaiting human review." : rag.answer,
        promptTokens: usage.input, completionTokens: usage.output, costUsd,
        metadata: { model, citations:visible, confidence, available: enabled, synthetic:live,
          reviewStatus:held?"PENDING":null },
        createdAt: new Date(Math.max(Date.now(), userMessage.createdAt?.getTime() + 1 || Date.now())),
      },
    });
    if(held) await tx.reviewQueue.create({data:{messageId:assistantMessage.id,ownerId:userId,question:data.content,
      generatedAnswer:rag.answer,sources:citations,confidence,...computePriority(confidence)}});
    await tx.usageLog.create({
      data: { userId, action: "chat", tokens: usage.input + usage.output, costUsd },
    });
    if (enabled) await tx.aITrace.create({ data: { ...scope, taskType: "chat",
      details: { messageId: assistantMessage.id, confidence, chunks: citations.map(c => c.chunkId) } } });
    return { userMessage, assistantMessage: { ...assistantMessage, citations:visible } };
  });
  if (enabled && routes.memory?.length) appEvents.emit("memory:extract",{scope,messageId:result.userMessage.id});
  appEvents.emit("ai:chat-completed", { ...scope, conversationId, model: rag.model, ...rag.usage, costUsd: rag.costUsd });

  // Invalidate only after the transaction has committed successfully.
  await cacheDelPattern(`conversations:${userId}:*`);
  return result;
}
