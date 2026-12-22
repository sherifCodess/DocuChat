import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appEvents } from "../../src/lib/events";
import { config } from "../../src/lib/config";
import { catchUpPortfolio, startPortfolio } from "../../src/queues/portfolio";
import { cacheRedis } from "../../src/cache/connection";
import { prisma } from "../../src/lib/prisma";
import { cleanupMemory } from "../../src/services/memory.service";
import { escalate } from "../../src/services/review.service";
import { reconcileInterrupted } from "../../src/queues/maintenance";

vi.mock("../../src/lib/prisma", () => ({
  prisma: { reviewQueue: { findFirst: vi.fn() }, usageLog: { findFirst: vi.fn() } },
}));
vi.mock("../../src/services/memory.service", () => ({ cleanupMemory: vi.fn() }));
vi.mock("../../src/services/review.service", () => ({ escalate: vi.fn() }));
vi.mock("../../src/queues/maintenance", () => ({ reconcileInterrupted: vi.fn() }));
vi.mock("../../src/queues/recovery", () => ({ recoverPending: vi.fn(async () => undefined) }));
vi.mock("../../src/lib/logger", () => ({ logger: { error: vi.fn() } }));

let stop: (() => Promise<void>) | undefined;
const tasks = () => ({
  review: vi.fn(async () => false),
  cleanup: vi.fn(async (_period: number) => {}),
  recover: vi.fn(async () => {}),
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 21, 12));
});
afterEach(async () => {
  await stop?.();
  stop = undefined;
  vi.useRealTimers();
});

it("retains continuous by default and avoids idle polling after the document grace period", async () => {
  expect(config.DEPLOYMENT_PROFILE).toBe("continuous");
  const t = tasks();
  stop = startPortfolio(t);
  await catchUpPortfolio();
  await vi.advanceTimersByTimeAsync(59 * 60_000);
  expect(t.review).toHaveBeenCalledTimes(1);
  expect(t.cleanup).toHaveBeenCalledTimes(1);
  expect(t.recover).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(91_000);
  expect(t.review).toHaveBeenCalledTimes(2);
  expect(t.recover).toHaveBeenCalledTimes(3);
});

it("wakes for interrupted submissions and checks active deadlines on the five-minute cadence", async () => {
  const t = tasks();
  stop = startPortfolio(t);
  await vi.advanceTimersByTimeAsync(60_000);
  t.review.mockResolvedValueOnce(true);
  appEvents.emit("ai:chat-completed");
  appEvents.emit("queue:recheck");
  await vi.advanceTimersByTimeAsync(31_000);
  expect(t.recover).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(t.review).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(t.review).toHaveBeenCalledTimes(3);
  appEvents.emit("ai:zero-reserved");
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(t.review).toHaveBeenCalledTimes(4);
});

it("catches up the 03 UTC cutoff after suspension and coalesces waiting requests", async () => {
  const t = tasks();
  vi.setSystemTime(Date.UTC(2026, 11, 21, 2, 59));
  stop = startPortfolio(t);
  await catchUpPortfolio();
  vi.setSystemTime(Date.UTC(2026, 11, 23, 4));
  await Promise.all([catchUpPortfolio(), catchUpPortfolio()]);
  expect(t.cleanup.mock.calls[1][0] - t.cleanup.mock.calls[0][0]).toBe(3);
  expect(t.cleanup).toHaveBeenCalledTimes(2);
  expect(t.recover).toHaveBeenCalledTimes(2);
  await stop();
  stop = undefined;
  appEvents.emit("queue:recheck");
  await vi.advanceTimersByTimeAsync(6 * 60_000);
  expect(t.recover).toHaveBeenCalledTimes(2);
  await expect(catchUpPortfolio()).rejects.toThrow("not running");
});

it("retries incomplete cleanup without marking an incomplete period done", async () => {
  vi.mocked(cleanupMemory).mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue(undefined);
  stop = startPortfolio();
  await expect(catchUpPortfolio()).rejects.toThrow("incomplete");
  expect(cacheRedis.set).not.toHaveBeenCalled();
  expect(escalate).toHaveBeenCalledOnce();
  expect(reconcileInterrupted).toHaveBeenCalledOnce();
  expect(prisma.reviewQueue.findFirst).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(30_000);
  await catchUpPortfolio();
  expect(cleanupMemory).toHaveBeenCalledTimes(2);
  expect(cacheRedis.set).toHaveBeenCalledOnce();
});

it("backs off when the next daily cleanup fails instead of spinning on an overdue date", async () => {
  const t = tasks();
  vi.setSystemTime(Date.UTC(2026, 11, 21, 2, 59));
  stop = startPortfolio(t);
  await catchUpPortfolio();
  t.cleanup.mockRejectedValueOnce(new Error("unavailable"));
  await vi.advanceTimersByTimeAsync(60_000);
  await expect(catchUpPortfolio()).rejects.toThrow("retry pending");
  await vi.advanceTimersByTimeAsync(29_999);
  expect(t.cleanup).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(t.cleanup).toHaveBeenCalledTimes(3);
});
