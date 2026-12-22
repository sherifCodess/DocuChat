import { requireDemo } from "../ai/access";
import { createHash } from "node:crypto";
import type { Scope } from "../ai/contracts";
import { routes } from "../ai/routes";
import { cacheGet, cacheSet } from "../cache/cache";
import { CACHE_TTL } from "../cache/ttl";
import { appEvents } from "../lib/events";
import { logger } from "../lib/logger";
import { embeddingHitRate } from "../lib/metrics";
import { mcpComplete } from "./mcp.service";

export const profile = () => routes.embedding?.[0]?.profile;
function valid(v: unknown): v is number[] {
  return Array.isArray(v) && v.length === 1536 && v.every(n => Number.isFinite(Math.fround(n)))
    && v.some(n => Math.fround(n) !== 0);
}

export async function embed(scope: Scope, texts: string[], documentId?: string, task: "RETRIEVAL_QUERY"|"RETRIEVAL_DOCUMENT"="RETRIEVAL_QUERY") {
  requireDemo(scope.userId);
  const space = profile();
  if (!space) throw new Error("Embedding profile unavailable");
  const keys = texts.map(text => "embed:" + createHash("sha256")
    .update(JSON.stringify([scope.userId, space, task, text])).digest("hex"));
  const vectors = new Map<string, number[]>();
  const unique = [...new Map(keys.map((key,i) => [key, texts[i]])).entries()];
  let hits = 0;
  const size = space.startsWith("gemini-") ? 4 : 100;
  for (let i = 0; i < unique.length;) {
    const batch = unique.slice(i, i+size);
    // Four 2,000-character chunks can exceed the minute budget in UTF-8.
    // Retain complete chunks and leave room for the request envelope.
    while (size === 4 && batch.length > 1 &&
        Buffer.byteLength(JSON.stringify(batch.map(pair => pair[1]))) > 23000) batch.pop();
    i += batch.length;
    await Promise.all(batch.map(async ([key]) => {
      const cached = await cacheGet<number[]>(key);
      if (valid(cached)) { vectors.set(key, cached); hits++; }
    }));
    const missing = batch.filter(([key]) => !vectors.has(key));
    if (!missing.length) continue;
    const result = await mcpComplete(scope, "embedding", { embeddingTask: task, texts: missing.map(pair => pair[1]), maxTokens: 0 }, documentId);
    const sorted = result.embeddings?.slice().sort((a,b) => a.index - b.index);
    if (!sorted || sorted.length !== missing.length || sorted.some((item,i) => item.index !== i || !valid(item.vector))) {
      throw new Error("Invalid embedding response");
    }
    await Promise.all(sorted.map(async ({ index, vector }) => {
      const key = missing[index][0];
      vectors.set(key, vector);
      await cacheSet(key, vector, CACHE_TTL.EMBEDDINGS);
    }));
    appEvents.emit("ai:embedding-generated", { userId: scope.userId, documentId,
      tokens: result.usage.input, costUsd: result.costUsd, model: result.model });
  }
  embeddingHitRate.set(unique.length ? hits / unique.length : 0);
  logger.info("embedding:cache", { hits, misses: unique.length - hits });
  return keys.map(key => vectors.get(key)!);
}
