import { AsyncLocalStorage } from "node:async_hooks";

// Async context follows service calls and EventEmitter listeners in this process.
// BullMQ crosses the process boundary, so its payload carries the same ID.
export const requestContext = new AsyncLocalStorage<string>();
