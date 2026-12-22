import { createHash } from "node:crypto";
import { prisma } from "../lib/prisma";
import { cacheGetOrSet, cacheDel } from "../cache/cache";
import { cacheRedis } from "../cache/connection";
import { keyPrefix } from "../lib/namespace";
import { AppError } from "../lib/errors";
import { logger } from "../lib/logger";
import { appEvents } from "../lib/events";
import { requireDemo } from "../ai/access";
import { isEvaluation } from "../ai/evaluation";
import { routes } from "../ai/routes";
import type { Provider, Request, Response, Scope, Task, Usage } from "../ai/contracts";

const budgets: Record<string, number> = { free: 1, pro: 20, enterprise: 200 };
const promptKey = (task: Task) => "prompt:" + task + ":active";
export async function resolvePrompt(task: Task, userId: string) {
  if (task === "embedding") return { version: "none", content: "" };
  const prompts = await cacheGetOrSet(promptKey(task), 300, () => prisma.promptTemplate.findMany({
    where: { taskType: task, isActive: true }, orderBy: { version: "asc" },
    select: { version: true, content: true },
  }));
  if (!prompts.length) throw new AppError("No active prompt", 503, "PROMPT_UNAVAILABLE");
  return prompts[createHash("sha256").update(userId).digest().readUInt32BE() % prompts.length];
}

export async function activatePrompts(task: Task, versions: string[]) {
  if (!versions.length) throw new Error("An active version is required");
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "PromptTemplate" WHERE "taskType" = ${task} ORDER BY id FOR UPDATE`;
    await tx.promptTemplate.updateMany({ where: { taskType: task }, data: { isActive: false } });
    const result = await tx.promptTemplate.updateMany({
      where: { taskType: task, version: { in: versions } }, data: { isActive: true },
    });
    if (result.count !== versions.length) throw new Error("Invalid prompt selection");
  });
  await cacheDel(promptKey(task));
}

function price(model: Provider, tokens: Usage) {
  if (![tokens.input, tokens.output].every(n => Number.isSafeInteger(n) && n >= 0)
    || ![model.inputPerMillion, model.outputPerMillion].every(n => Number.isFinite(n) && n >= 0)) {
    throw new Error("Invalid usage or pricing");
  }
  return (tokens.input * model.inputPerMillion + tokens.output * model.outputPerMillion) / 1e6;
}

// Serialize reservations per user, release the lock before calling any adapter.
// Only ai_call and ai_reserved contribute to the budget. Summaries never count twice.
async function reserve(scope: Scope, ceiling: number, month: Date) {
  const { userId, meter } = scope;
  if (meter && (meter.cost >= meter.ceiling || meter.cost + ceiling > meter.ceiling)) {
    throw new AppError("Agent budget reached", 429, "AGENT_COST_LIMIT");
  }
  return prisma.$transaction(async tx => {
    const [user] = await tx.$queryRaw<{ tier: string }[]>`
      SELECT tier FROM "User" WHERE id = ${userId} AND "deletedAt" IS NULL AND "isActive" FOR UPDATE`;
    if (!user) throw new AppError("Account unavailable", 403, "FORBIDDEN");
    const limit = Object.hasOwn(budgets, user.tier) ? budgets[user.tier] : budgets.free;
    const sum = await tx.usageLog.aggregate({
      where: { userId, createdAt: { gte: month }, action: { in: ["ai_call", "ai_reserved"] } },
      _sum: { costUsd: true },
    });
    const spent = sum._sum.costUsd ?? 0;
    if (spent >= limit || spent + ceiling > limit) throw new AppError("Monthly AI budget exhausted", 429, "BUDGET_EXHAUSTED");
    if (spent + ceiling >= limit * 0.8) logger.warn("ai:budget_warning", { userId, spent, limit });
    return tx.usageLog.create({ data: { userId, action: "ai_reserved", tokens: 0, costUsd: ceiling } });
  });
}

export async function mcpComplete(scope: Scope, task: Task, input: Partial<Request>, documentId?: string) {
  requireDemo(scope.userId);
  const chain = routes[task];
  if (!chain?.length) throw new AppError("AI is not configured", 503, "AI_UNAVAILABLE");
  const prompt = await resolvePrompt(task, scope.userId);
  const request: Request = { temperature: 0.1, maxTokens: 1500, ...input, messages: [
    ...(prompt.content ? [{ role: "system" as const, content: prompt.content }] : []), ...input.messages ?? [],
  ] };
  for (const [index, model] of chain.entries()) {
    scope.signal?.throwIfAborted();
    if (task === "embedding" && (!model.profile || model.profile !== chain[0].profile)) continue;
    const started = Date.now();
    const month = new Date(started);
    month.setUTCDate(1);
    month.setUTCHours(0,0,0,0);
    const reservation = await reserve(scope, price(model, model.upperBound(request)), month);
    if (reservation.costUsd === 0) appEvents.emit("ai:zero-reserved");
    const signal = AbortSignal.any([AbortSignal.timeout(30000), ...(scope.signal ? [scope.signal] : [])]);
    let onAbort: (() => void) | undefined;
    let result: Response | undefined;
    let costUsd = 0;
    const audit = async (status: string) => {
      await prisma.aIAuditLog.create({ data: {
        userId: scope.userId, correlationId: scope.correlationId, taskType: task, model: model.name,
        promptVersion: prompt.version, latencyMs: Date.now() - started, fallbackUsed: index > 0,
        inputTokens: result?.usage.input ?? 0, outputTokens: result?.usage.output ?? 0, costUsd,
        inputSummary: JSON.stringify({ messages: request.messages.length, texts: request.texts?.length }),
        outputSummary: JSON.stringify({ status, characters: result?.content?.length, calls: result?.calls?.length }),
      } }).catch(() => logger.error("ai:audit_failed", { correlationId: scope.correlationId }));
    };
    try {
      signal.throwIfAborted();
      result = await Promise.race([model.execute(request, signal), new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error("Timeout"));
        signal.addEventListener("abort", onAbort, { once: true });
      })]);
    } catch (error) {
      await audit(error instanceof AppError ? error.code : "failed");
      if (reservation.costUsd===0) await prisma.usageLog.update({where:{id:reservation.id},data:{action:"ai_interrupted"}});
      if (isEvaluation()) throw error;
      if (error instanceof AppError && error.code!=="AI_TRANSIENT") throw error;
      // An interrupted call can still be billable. Keep the reservation until reconciled.
      if (scope.meter) scope.meter.cost += reservation.costUsd;
      if (scope.signal?.aborted) scope.signal.throwIfAborted();
      continue;
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
    costUsd = price(model, result.usage);
    const tokens = result.usage.input + result.usage.output;
    await prisma.usageLog.update({ where: { id: reservation.id }, data: {
      action: "ai_call", costUsd, tokens, metadata: JSON.stringify({ task, documentId, model: model.name, correlationId: scope.correlationId }),
    } });
    if (scope.meter) { scope.meter.cost += costUsd; scope.meter.tokens += tokens; }
    await audit("completed");
    const key = keyPrefix + "budget:" + scope.userId + ":" + month.toISOString().slice(0, 7);
    month.setUTCMonth(month.getUTCMonth() + 1);
    await cacheRedis.multi().incrbyfloat(key, costUsd).expireat(key, month.getTime()/1000 + 86400).exec()
      .catch(() => logger.warn("ai:budget_cache_failed"));
    if (costUsd > reservation.costUsd) throw new AppError("Unexpected model usage", 503, "INVALID_USAGE");
    return { ...result, costUsd, model: model.name, version: prompt.version, fallbackUsed: index > 0 };
  }
  throw new AppError("No available AI route", 503, "AI_UNAVAILABLE");
}
