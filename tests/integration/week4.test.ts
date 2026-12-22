import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import app from "../../src/app";
import { prisma } from "../../src/lib/prisma";
import { routes } from "../../src/ai/routes";
import type { Provider, Request as AIRequest } from "../../src/ai/contracts";
import { semanticSearch } from "../../src/services/search.service";
import { mcpComplete, resolvePrompt, activatePrompts } from "../../src/services/mcp.service";
import { runAgent } from "../../src/agents/executor";
import { refusal } from "../../src/services/rag.service";
import { embed } from "../../src/services/embedding.service";
import { worker } from "../../src/queues/document.worker";
import { documentQueue } from "../../src/queues/document.queue";
import { deadLetterQueue } from "../../src/queues/dead-letter.queue";
import { redisConnection, producerConnection } from "../../src/queues/connection";
import { cacheRedis } from "../../src/cache/connection";
import { cacheDelPatternStrict } from "../../src/cache/cache";
import { createAndLogin, bearer } from "../helpers/auth";
import { resetDatabase } from "../helpers/setup";

vi.unmock("../../src/cache/connection");
vi.unmock("../../src/queues/connection");
vi.unmock("../../src/queues/document.queue");
vi.unmock("../../src/queues/dead-letter.queue");
vi.unmock("../../src/queues/document.worker");

const usage = { input: 4, output: 2 };
const fake: Provider = { name: "fixture", inputPerMillion: 1, outputPerMillion: 2,
  upperBound: () => ({ input: 20, output: 20 }),
  execute: async () => ({ content: "Returns are allowed for 30 days [Source 1].", usage }) };
const vector = (text: string) => {
  const values = Array(1536).fill(0);
  const lower = text.toLowerCase();
  if (/refund|return/.test(lower)) values[0] = 1;
  if (/leave|holiday/.test(lower)) values[1] = 1;
  if (!values[0] && !values[1]) values[2] = 1;
  return values;
};
const encode = vi.fn(async ({ texts }: AIRequest) => ({ usage,
  embeddings: texts!.map((text, index) => ({ index, vector: vector(text) })).reverse() }));
const scope = { userId: "", correlationId: "week4-fixture" };
let token = "";
let other = "";
const upload = (name: string, content: Buffer, contentType: string, owner = token) => request(app)
  .post("/api/v1/documents/upload").set(bearer(owner)).attach("file", content, { filename: name, contentType });

function pdfFixture() {
  let pdf = "%PDF-1.4\n";
  const stream = "BT /F1 12 Tf 10 50 Td (Refunds for 30 days) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
  ];
  let table = "xref\n0 6\n0000000000 65535 f \n";
  objects.forEach((value, i) => {
    table += String(pdf.length).padStart(10,"0") + " 00000 n \n";
    pdf += (i+1) + " 0 obj\n" + value + "\nendobj\n";
  });
  return pdf + table + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + pdf.length + "\n%%EOF";
}
async function ingest(filename: string, text: string, mime: string) {
  const result = await upload(filename, Buffer.from(text), mime).expect(202);
  const id = result.body.data.document.id;
  expect(result.body.data.document).not.toHaveProperty("source");
  await vi.waitFor(async () => {
    const doc = await prisma.document.findUniqueOrThrow({ where: { id }, include: { source: true } });
    expect(doc.status).toBe("ready");
    expect(doc.source).toBeNull();
    expect(doc.indexedProfile).toBe("fixture-v1");
  }, { timeout: 20000 });
  return id;
}
beforeAll(async () => {
  await resetDatabase();
  await worker.waitUntilReady();
  token = (await createAndLogin("research@example.test")).accessToken;
  other = (await createAndLogin("second@example.test")).accessToken;
  scope.userId = (await prisma.user.findUniqueOrThrow({ where: { email: "research@example.test" } })).id;
  routes.embedding = [{ ...fake, name: "encoder", profile: "fixture-v1", execute: encode }];
  routes.chat = [fake];
}, 30000);
afterAll(async () => {
  await worker.close();
  await Promise.all([documentQueue.close(), deadLetterQueue.close()]);
  redisConnection.disconnect();
  producerConnection.disconnect();
  await cacheDelPatternStrict("*");
  cacheRedis.disconnect();
});

describe("Week 4 pipeline", () => {
  it("rejects malformed, binary, misleading and oversized uploads before persistence", async () => {
    await upload("a.pdf", Buffer.from("not pdf"), "application/pdf", other).expect(400);
    await upload("a.txt", Buffer.from([0,255]), "text/plain", other).expect(400);
    await upload("a.html", Buffer.from("test"), "text/html", other).expect(415);
    await upload("a.txt", Buffer.alloc(15000001, 65), "text/plain", other).expect(413);
    expect(await prisma.documentSource.count()).toBe(0);
  });
  it("ingests two formats, retrieves only current owned evidence and refuses missing topics", async () => {
    const first = await ingest("policy.txt", "Returns and refunds within 30 days.", "text/plain");
    const second = await ingest("benefits.md", "# Leave\nHoliday is paid. \u0060code\u0060", "text/markdown");
    const cases: [string, string[]][] = [
      ["Refund?", [first]], ["Returns policy", [first]], ["Summarize leave", [second]], ["Holiday?", [second]],
      ["Compare refunds and holidays", [first, second]], ["Leave vs returns", [first, second]],
      ["Summarize refunds", [first]], ["Leave eligibility", [second]], ["Planets?", []], ["Rainfall?", []],
    ];
    let precision = 0, recall = 0, reciprocal = 0;
    for (const [query, expected] of cases) {
      const hits = await semanticSearch(scope, query);
      const ids = hits.map(h => h.documentId);
      expect(ids.sort()).toEqual([...expected].sort());
      if (!expected.length) continue;
      const count = ids.filter(id => expected.includes(id)).length;
      precision += count / ids.length;
      recall += count / expected.length;
      reciprocal += 1 / (hits.findIndex(h => expected.includes(h.documentId)) + 1);
    }
    expect([precision/8,recall/8,reciprocal/8]).toEqual([1,1,1]);
    const otherUser = await prisma.user.findUniqueOrThrow({ where: { email: "second@example.test" } });
    expect(await semanticSearch({ ...scope, userId: otherUser.id }, "Refund?", first)).toEqual([]);
    const conversation = await request(app).post("/api/v1/conversations").set(bearer(token)).send({ documentId: first }).expect(201);
    const path = "/api/v1/conversations/" + conversation.body.data.id + "/messages";
    const ask = (content: string) => request(app).post(path).set(bearer(token)).send({ content });
    const answer = (await ask("Refund?").expect(201)).body.data.assistantMessage;
    expect(answer.citations[0]).toMatchObject({ documentId: first, index: 1, startChar: 0 });
    expect(answer.content).toContain("[Source 1]");
    expect((await ask("Planets?").expect(201)).body.data.assistantMessage.content).toBe(refusal);
    await request(app).post(path).set(bearer(other)).send({ content: "Refund?" }).expect(404);
    await request(app).post(path).set(bearer(token)).send({ content: "Leave?", documentId: second }).expect(422);
    expect(await prisma.aIAuditLog.count({ where: { taskType: "chat" } })).toBe(1);
    await prisma.document.update({ where: { id: first }, data: { deletedAt: new Date() } });
    expect(await semanticSearch(scope, "Refund?", first)).toEqual([]);
    await ask("Refund?").expect(422);
  }, 45000);
  it("extracts real PDF text and records page evidence", async () => {
    const id = await ingest("returns.pdf", pdfFixture(), "application/pdf");
    const [hit] = await semanticSearch(scope, "refund", id);
    expect(hit).toMatchObject({ page: 1, documentId: id, content: "Refunds for 30 days" });
  }, 30000);
  it("orders batches, deduplicates and reuses cached embeddings", async () => {
    encode.mockClear();
    const inputs = ["refund A","leave B","refund A"];
    const vectors = await embed(scope, inputs);
    expect(vectors).toEqual(inputs.map(vector));
    expect(await embed(scope, inputs)).toEqual(vectors);
    expect(encode).toHaveBeenCalledTimes(1);
    expect(encode.mock.calls[0][0].texts).toHaveLength(2);
  });
  it("validates tool calls, refuses unknown tools and audits a sourced answer", async () => {
    await ingest("benefits.md", "Paid leave", "text/markdown");
    let n = 0;
    routes.agent = [{ ...fake, execute: async () => ({ usage, calls: [
      { id: String(n), ...[
        { name: "constructor", arguments: {} },
        { name: "search_documents", arguments: { query: "leave", userId: "invalid" } },
        { name: "search_documents", arguments: { query: "leave" } },
        { name: "final_answer", arguments: { answer: "Paid leave", sources: ["benefits.md"], confidence: "high" } },
      ][n++] },
    ] }) }];
    const res = await request(app).post("/api/v1/agent/research").set(bearer(token)).send({ question: "leave?" }).expect(200);
    expect(res.body.data.metadata).toMatchObject({ iterations: 4, terminationReason: "completed" });
    expect(res.body.data.sources).toEqual(["benefits.md"]);
    const trace = await prisma.aITrace.findFirstOrThrow({ where: { taskType: "agent" } });
    expect(JSON.stringify(trace.details)).toContain("rejected");
    expect(JSON.stringify(trace.details)).not.toContain("Paid leave");
    routes.agent = [fake];
    expect((await runAgent(scope, "loop")).metadata.terminationReason).toBe("iteration_limit");
  }, 30000);
  it("terminates on an in-flight timeout and refuses a call exceeding the cost ceiling", async () => {
    routes.agent = [{ ...fake, execute: async () => new Promise<never>(() => {}) }];
    const timeout = await runAgent({ ...scope, signal: AbortSignal.timeout(100) }, "timeout");
    expect(timeout.metadata.terminationReason).toBe("timeout");
    const execute = vi.fn(fake.execute);
    routes.agent = [{ ...fake, inputPerMillion: 1000000, execute }];
    const limited = await runAgent(scope, "expensive");
    expect(limited.metadata.terminationReason).toBe("cost_limit");
    expect(execute).not.toHaveBeenCalled();
  });
  it("resolves active versions, falls back, records actual usage and enforces budgets", async () => {
    await activatePrompts("chat", ["v1"]);
    expect((await resolvePrompt("chat", scope.userId)).version).toBe("v1");
    routes.chat = [{ ...fake, name: "down", execute: async () => { throw new Error("simulated"); } }, fake];
    const response = await mcpComplete(scope, "chat", { messages: [{role:"user",content:"sensitive input"}] });
    expect(response.fallbackUsed).toBe(true);
    expect(response.costUsd).toBeCloseTo(0.000008, 8);
    const rows = await prisma.aIAuditLog.findMany();
    expect(JSON.stringify(rows)).not.toContain("sensitive input");
    expect(rows.some(r => r.fallbackUsed && r.model === "fixture")).toBe(true);
    await prisma.usageLog.create({ data: { userId: scope.userId, action: "ai_call", costUsd: 1, tokens: 100 } });
    await expect(mcpComplete(scope, "chat", {})).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });
  });
});
