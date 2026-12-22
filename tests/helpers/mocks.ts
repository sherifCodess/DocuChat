import { vi } from "vitest";

// Every test file gets harmless fakes instead of the real queue, worker and Redis connection,
// so tests are deterministic and need no Redis. tests/queue/* un-mocks them to use the real ones.
vi.mock("../../src/queues/connection", () => ({
  redisConnection: {},
}));

vi.mock("../../src/queues/document.queue", () => ({
  documentQueue: {
    name: "document-processing",
    add: vi.fn(),
    getJobs: vi.fn().mockResolvedValue([]),
    getJob: vi.fn().mockResolvedValue(undefined),
  },
  queueDocumentForProcessing: vi.fn().mockResolvedValue("test-job-id"),
}));

vi.mock("../../src/queues/dead-letter.queue", () => ({
  deadLetterQueue: {
    name: "dead-letter",
    add: vi.fn(),
    getJobs: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("../../src/queues/document.worker", () => ({
  worker: { on: vi.fn(), close: vi.fn() },
}));

vi.mock("../../src/config/bull-board", () => ({
  bullBoardAdapter: {
    getRouter: () => (_req: any, res: any) =>
      res.status(200).send("bull-board"),
  },
}));

vi.mock("../../src/cache/connection", () => ({
  cacheRedis: {
    on: vi.fn(),
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue("OK"),
    del: vi.fn().mockResolvedValue(1),
    scan: vi.fn().mockResolvedValue(["0", []]),
    eval: vi.fn().mockImplementation(async (script: string) => {
      if (script.includes("WITHSCORES")) return [1, 60000];
      if (script.includes("INCR")) return [1, 900];
      return 1;
    }),
    ping: vi.fn().mockResolvedValue("PONG"),
    multi: () => ({ incrbyfloat: () => ({ expireat: () => ({ exec: async () => [] }) }) }),
  },
}));
