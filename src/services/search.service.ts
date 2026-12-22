import { live } from "../ai/routes";
import { Prisma } from "@prisma/client";
import type { Scope } from "../ai/contracts";
import { prisma } from "../lib/prisma";
import { embed, profile } from "./embedding.service";

export type Hit = { chunkId: string; documentId: string; documentTitle: string; chunkIndex: number;
  tokenCount: number; content: string; score: number; startChar: number | null; endChar: number | null;
  page: number | null; revision: number };

export async function semanticSearch(scope: Scope, query: string, documentId?: string, topK = 10, minScore = 0.3) {
  if (!Number.isInteger(topK) || topK < 1 || topK > 10 || !Number.isFinite(minScore) || minScore < 0 || minScore > 1) {
    throw new RangeError("Invalid retrieval options");
  }
  const space = profile();
  if (!space) return [];
  const [embedding] = await embed(scope, [query], documentId);
  const vector = JSON.stringify(embedding);
  const matches = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL hnsw.iterative_scan = strict_order`;
    return tx.$queryRaw<Hit[]>`
      SELECT c.id AS "chunkId", c."documentId", d.title AS "documentTitle", c.index AS "chunkIndex",
        c.content, c."tokenCount", c."startChar", c."endChar", c.page, c.revision,
        1 - (c.embedding <=> ${vector}::vector) AS score
      FROM "Chunk" c JOIN "Document" d ON c."documentId" = d.id AND c.revision = d.revision
      WHERE d."userId" = ${scope.userId} AND d."deletedAt" IS NULL AND d.status = 'ready'
        AND (NOT ${live} OR d.synthetic) AND d."indexedProfile" = ${space} AND c.embedding IS NOT NULL
        ${documentId ? Prisma.sql`AND d.id = ${documentId}` : Prisma.empty}
      ORDER BY c.embedding <=> ${vector}::vector LIMIT ${topK}`;
  });
  return matches.filter(hit => hit.score >= minScore);
}
