// Keep a test run's queues, locks, counters and ordinary cache entries isolated.
const run = process.env.TEST_NAMESPACE;
if (process.env.NODE_ENV === "test" && !run) throw new Error("Test namespace required");
if (run && !/^[a-f0-9-]{36}$/.test(run)) throw new Error("Invalid test namespace");

export const queuePrefix = run ? "bull:test:" + run : "bull";
export const keyPrefix = run ? "docuchat:test:" + run + ":" : "docuchat:";
