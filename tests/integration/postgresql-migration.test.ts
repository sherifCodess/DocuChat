import { expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, readdirSync, unlinkSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { snapshot, rehearse } from "../../scripts/migration/rehearse";
import { prisma } from "../../src/lib/prisma";

it("restores a consistent synthetic SQLite snapshot, verifies all models and rolls back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "docuchat-test-"));
  const file = join(dir, "fixture.db");
  const copy = join(dir, "backup.db");
  const db = new DatabaseSync(file);
  try {
    for (const name of readdirSync("prisma/migrations").sort().filter(n => /^\d+_/.test(n))) {
      db.exec(readFileSync(join("prisma/migrations",name,"migration.sql"),"utf8"));
    }
    db.exec(`
      INSERT INTO User(id,email,passwordHash,updatedAt) VALUES ('u','fixture@example.test','inert',CURRENT_TIMESTAMP);
      INSERT INTO Role(id,name,isDefault,updatedAt) VALUES('r','member',1,CURRENT_TIMESTAMP);
      INSERT INTO Permission(id,name,resource,action) VALUES('p','read','documents','read');
      INSERT INTO RolePermission(roleId,permissionId) VALUES('r','p');
      INSERT INTO UserRole(userId,roleId) VALUES('u','r');
      INSERT INTO RefreshToken(id,userId,token,expiresAt) VALUES('t','u','inert',CURRENT_TIMESTAMP);
      INSERT INTO Document(id,userId,title,content,updatedAt,deletedAt) VALUES('d','u','Fixture','text',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
      INSERT INTO Chunk(id,documentId,"index",content,tokenCount) VALUES('k','d',0,'text',1);
      INSERT INTO Conversation(id,userId,documentId,title,updatedAt) VALUES('c','u','d','Fixture',CURRENT_TIMESTAMP);
      INSERT INTO Message(id,conversationId,documentId,role,content) VALUES('m','c','d','user','hello');
      INSERT INTO UsageLog(id,userId,action,tokens,costUsd) VALUES('l','u','chat',1,0.001);
      INSERT INTO WebhookEvent(id,provider,eventType,payload) VALUES('e','test','test','{}');
    `);
    await snapshot(file, copy);
    await expect(snapshot(file, copy)).rejects.toThrow("overwrite");
    for (let i=0; i<2; i++) expect(Object.values(await rehearse(copy))).toEqual(Array(12).fill(1));
    const schemas = await prisma.$queryRaw`SELECT 1 FROM pg_namespace WHERE nspname LIKE 'rehearsal_%'`;
    expect(schemas).toEqual([]);
  } finally {
    db.close();
    for (const name of readdirSync(dir)) unlinkSync(join(dir,name));
    rmdirSync(dir);
  }
}, 30000);

it("has a cosine HNSW plan available for 1536-dimensional retrieval", async () => {
  const plan = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
    const vector = JSON.stringify([1,...Array(1535).fill(0)]);
    return tx.$queryRaw`EXPLAIN SELECT id FROM "Chunk" ORDER BY embedding <=> ${vector}::vector LIMIT 10`;
  });
  expect(JSON.stringify(plan)).toContain("Chunk_embedding_hnsw");
});
