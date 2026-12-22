import { live, requireDemo } from "../ai/access";
import { isEvaluation } from "../ai/evaluation";
import { discoverExternalTools } from "../mcp/client";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";
import { appEvents } from "../lib/events";
import { agentCost, agentIterations, agentTerminations } from "../lib/metrics";
import { semanticSearch, type Hit } from "../services/search.service";
import { mcpComplete } from "../services/mcp.service";
import { refusal } from "../services/rag.service";
import type { Scope, Message } from "../ai/contracts";
import { idSchema } from "../validators/id.validator";

const id = idSchema("Invalid document reference");
const registry = {
  search_documents: z.strictObject({ query: z.string().trim().min(3).max(500), documentId: id.optional(),
    topK: z.number().int().min(1).max(10).default(5) }).describe("Find passages in your documents"),
  get_document_summary: z.strictObject({ documentId: id }).describe("Summarize a previously retrieved document"),
  analyze_chunks: z.strictObject({ chunkIds: z.array(id).min(1).max(10), question: z.string().min(1).max(500) })
    .describe("Compare or extract facts from previously retrieved chunks"),
  final_answer: z.strictObject({ answer: z.string().trim().min(1).max(10000),
    sources: z.array(z.string().max(500)).max(30), confidence: z.enum(["low", "medium", "high"]) })
    .describe("Answer from evidence with exact source titles"),
};
const tools = Object.entries(registry).map(([name, schema]) => ({
  type: "function", function: { name, description: schema.description, parameters: z.toJSONSchema(schema, { io: "input" }) },
}));
type Final = z.infer<typeof registry.final_answer>;
type Reason = "completed" | "timeout" | "iteration_limit" | "cost_limit" | "error";
type Step = { iteration: number; phase: string; durationMs: number; costUsd: number; tool?: string; outcome: string };

export async function runAgent(user: Scope, question: string) {
  const start = Date.now();
  const meter = { cost: 0, tokens: 0, ceiling: 0.50 };
  const signal = AbortSignal.any([AbortSignal.timeout(60000), ...(user.signal ? [user.signal] : [])]);
  const scope = { ...user, signal, meter };
  const trace: Step[] = [];
  const messages: Message[] = [{ role: "user", content: question }];
  const evidence = new Map<string, Hit>();
  let iterations = 0;
  requireDemo(user.userId);
  let searches = 0;
  let external:Awaited<ReturnType<typeof discoverExternalTools>>|undefined;
  let final: Final | undefined;
  let reason: Reason = "iteration_limit";
  const record = (phase: string, since: number, outcome: string, tool?: string) =>
    trace.push({ iteration: iterations, phase, durationMs: Date.now()-since, costUsd: meter.cost, outcome, tool });

  async function execute(name: string, args: unknown) {
    if (typeof args === "string") args = JSON.parse(args);
    switch (name) {
      case "search_documents": {
        const p = registry.search_documents.parse(args);
        if (++searches > 3) throw new Error("Search limit");
        const hits = await semanticSearch(scope, p.query, p.documentId, p.topK);
        for (const hit of hits) evidence.set(hit.chunkId, hit);
        return hits;
      }
      case "get_document_summary": {
        const p = registry.get_document_summary.parse(args);
        if (![...evidence.values()].some(hit => hit.documentId === p.documentId)) throw new Error("Unknown source");
        const rows = await prisma.chunk.findMany({ where: { documentId: p.documentId, document: {
          userId: scope.userId, deletedAt: null, status: "ready", ...(live?{synthetic:true}:{}) } }, orderBy: { index: "asc" }, take: 10,
          select: { content: true } });
        if (!rows.length) throw new Error("Unavailable");
        return (await mcpComplete(scope, "summary", { messages: [{ role: "user", content: JSON.stringify(rows) }] })).content;
      }
      case "analyze_chunks": {
        const p = registry.analyze_chunks.parse(args);
        const rows = p.chunkIds.map(key => evidence.get(key));
        if (rows.includes(undefined)) throw new Error("Unknown chunk");
        return (await mcpComplete(scope, "summary", {
          messages: [{ role: "user", content: JSON.stringify({ question: p.question, rows }) }],
        })).content;
      }
      case "final_answer": {
        const out = registry.final_answer.parse(args);
        const names = new Set([...evidence.values()].map(hit => hit.documentTitle));
        if (out.sources.some(s => !names.has(s))) throw new Error("Unknown source");
        final = out.sources.length ? out : { answer: refusal, confidence: "low", sources: [] };
        return "completed";
      }
      default:
        if(!external) throw new Error("Unknown tool");
        return external.callExternalTool(name,args);
    }
  }

  try {
    external=await discoverExternalTools(signal).catch(()=>undefined);
    const available=[...tools,...external?.tools??[]];
    while (iterations < 10 && !final) {
      signal.throwIfAborted();
      const since = Date.now();
      iterations++;
      const response = await mcpComplete(scope, "agent", { messages, tools:available });
      const calls = response.calls ?? [];
      record("think", since, calls.length ? "tools" : "missing_call");
      if (!calls.length || calls.length > 10) {
        messages.push({ role: "user", content: "Use the registered tools and finish with final_answer." });
        continue;
      }
      messages.push({ role: "assistant", content: "", calls });
      for (const call of calls) {
        signal.throwIfAborted();
        const at = Date.now();
        const tool = available.some(t=>t.function.name===call.name) ? call.name : "unknown";
        record("act", at, "requested", tool);
        try {
          const data = await execute(tool, call.arguments);
          record("observe", at, "ok", tool);
          if (final) break;
          messages.push({ role: "tool", callId: call.id, content: JSON.stringify(data) ?? "No data" });
        } catch (error) {
          record("observe", at, "rejected", tool);
          if (isEvaluation() || error instanceof AppError || signal.aborted) throw error;
          messages.push({ role: "tool", callId: call.id, content: "Tool unavailable or invalid arguments" });
        }
      }
    }
    if (final) reason = "completed";
  } catch (error) {
    if (isEvaluation()) throw error;
    record("terminate", start, signal.aborted ? "timeout" : "blocked");
    if (error instanceof AppError && ["BUDGET_EXHAUSTED","AI_QUOTA","QUOTA_UNAVAILABLE"].includes(error.code)) {
      await prisma.aITrace.create({ data: { userId: user.userId, correlationId: user.correlationId, taskType: "agent", details: trace } });
      throw error;
    }
    reason = signal.aborted ? "timeout" : error instanceof AppError && error.code === "AGENT_COST_LIMIT" ? "cost_limit" : "error";
  } finally {await external?.close();}
  const docs = [...new Map([...evidence.values()].map(h => [h.documentId,h])).values()];
  if (docs.length && await prisma.document.count({ where: { userId: user.userId, deletedAt: null, status: "ready",
    OR: docs.map(h => ({ id: h.documentId, revision: h.revision })) } }) !== docs.length) {
    throw new AppError("Document changed", 409, "DOCUMENT_CHANGED");
  }
  const metadata = { iterations, costUsd: meter.cost, terminationReason: reason, durationMs: Date.now()-start };
  const partial = docs.map(h => h.documentTitle);
  const result = final ?? { answer: "Research stopped (" + reason + "). " +
    (partial.length ? "Relevant documents are listed in sources." : refusal), sources: partial, confidence: "low" };
  await prisma.$transaction([
    prisma.aITrace.create({ data: { userId: user.userId, correlationId: user.correlationId, taskType: "agent", details: trace } }),
    prisma.usageLog.create({ data: { userId: user.userId, action: "agent_run", tokens: meter.tokens,
      costUsd: meter.cost, metadata: JSON.stringify({ ...metadata, correlationId: user.correlationId,
        tools: trace.filter(t => t.phase === "act").map(t => t.tool), confidence: result.confidence }) } }),
  ]);
  agentIterations.observe(iterations);
  agentCost.observe(meter.cost);
  agentTerminations.inc({ reason });
  appEvents.emit("agent:completed", { userId: user.userId, correlationId: user.correlationId, ...metadata });
  return { ...result, metadata };
}
