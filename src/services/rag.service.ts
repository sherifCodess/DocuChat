import { detectPromptInjection } from "../lib/promptSanitizer";
import type { Message, Scope } from "../ai/contracts";
import { estimateTokens } from "../lib/chunker";
import { mcpComplete } from "./mcp.service";
import { semanticSearch, type Hit } from "./search.service";

export const refusal = "I couldn't find information about that in your documents.";
export function assembleContext(hits: Hit[]) {
  let context = "";
  const citations: (Omit<Hit, "content"> & { index: number })[] = [];
  for (const hit of hits) {
    if (citations.some(c => c.documentId === hit.documentId && Math.abs(c.chunkIndex - hit.chunkIndex) <= 1)) continue;
    const { content, ...source } = hit;
    const index = citations.length + 1;
    const next = context + "[Source " + index + "] " + JSON.stringify({ title: hit.documentTitle,
      section: hit.chunkIndex + 1, content }) + "\n";
    if (estimateTokens(next) > 3500) continue;
    context = next;
    citations.push({ index, ...source });
  }
  return { context, citations };
}

export function computeConfidence(chunks: {score:number}[]) {
  if (!chunks.length) return 0;
  const n=chunks.length;
  const weighted=chunks.reduce((sum,c,i)=>sum+c.score*(n-i),0)/(n*(n+1)/2);
  return Math.max(0,Math.min(1,Math.round(weighted*100)/100));
}

export async function answerQuestion(scope: Scope, question: string, history: Message[], documentId?: string) {
  const hits=detectPromptInjection(question).isSuspicious?[]:
    (await semanticSearch(scope,question,documentId)).filter(h=>!detectPromptInjection(h.content+" "+h.documentTitle).isSuspicious);
  const { context, citations } = assembleContext(hits);
  const confidence=computeConfidence(hits);
  if (!context) return { answer: refusal, citations: [], confidence, usage: { input: 0, output: 0 }, costUsd: 0, model: null };
  const result = await mcpComplete(scope, "chat", { messages: [...history.slice(-10),
    { role: "user", content: JSON.stringify({ context, question }) }] }, documentId);
  const refs = [...(result.content ?? "").matchAll(/\[Source (\d+)\]/g)].map(m => Number(m[1]));
  const supported = refs.length && refs.every(n => n >= 1 && n <= citations.length);
  return { answer: supported ? result.content! : refusal, citations: supported ? citations.filter(c => refs.includes(c.index)) : [],
    confidence, usage: result.usage, costUsd: result.costUsd, model: result.model };
}
