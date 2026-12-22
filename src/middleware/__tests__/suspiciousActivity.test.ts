import { describe, expect, it, vi, beforeEach } from "vitest";
import { cacheRedis } from "../../cache/connection";
import { logger } from "../../lib/logger";
import { trackSuspiciousActivity } from "../suspiciousActivity";

vi.mock("../../lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}));

describe("trackSuspiciousActivity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(cacheRedis.eval).mockResolvedValue(51 as never);
    vi.mocked(cacheRedis.set).mockResolvedValue("OK" as never);
  });

  it("records successful document reads and alerts once the threshold is exceeded", async () => {
    let finish: (() => void) | undefined;
    const req: any = {
      user: { id: "user-1" },
      params: { id: "document-51" },
      fingerprint: "0123456789abcdef",
    };
    const res: any = {
      statusCode: 200,
      once: vi.fn((event: string, callback: () => void) => {
        if (event === "finish") finish = callback;
      }),
    };

    trackSuspiciousActivity(req, res, vi.fn());
    finish?.();
    await new Promise((resolve) => setImmediate(resolve));

    expect(cacheRedis.eval).toHaveBeenCalledOnce();
    expect(cacheRedis.set).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith(
      "Suspicious document access volume detected",
      expect.objectContaining({
        userId: "user-1",
        uniqueDocuments: 51,
        threshold: 50,
      }),
    );
  });

  it("does not count unsuccessful responses", async () => {
    let finish: (() => void) | undefined;
    const req: any = {
      user: { id: "user-1" },
      params: { id: "document-1" },
    };
    const res: any = {
      statusCode: 404,
      once: (_event: string, callback: () => void) => {
        finish = callback;
      },
    };

    trackSuspiciousActivity(req, res, vi.fn());
    finish?.();
    await new Promise((resolve) => setImmediate(resolve));

    expect(cacheRedis.eval).not.toHaveBeenCalled();
  });

  it("does not fail the request when Redis telemetry fails", async () => {
    let finish: (() => void) | undefined;
    vi.mocked(cacheRedis.eval).mockRejectedValueOnce(new Error("Redis unavailable"));

    const req: any = {
      user: { id: "user-1" },
      params: { id: "document-1" },
    };
    const res: any = {
      statusCode: 200,
      once: (_event: string, callback: () => void) => {
        finish = callback;
      },
    };

    const next = vi.fn();
    trackSuspiciousActivity(req, res, next);
    finish?.();
    await new Promise((resolve) => setImmediate(resolve));

    expect(logger.error).toHaveBeenCalled();
    expect(next).toHaveBeenCalledOnce();
  });
});
