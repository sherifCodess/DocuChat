import { connectRedis } from "../lib/redis";
import { config } from "../lib/config";

// A Redis queue marker wakes a blocked worker immediately when a job arrives.
// Lock renewal and retry budgets remain unchanged.
export const workerTiming = config.DEPLOYMENT_PROFILE === "portfolio"
  ? { drainDelay: 120, stalledInterval: 60_000 }
  : {};

export const producerConnection = connectRedis("producer");
export const redisConnection = connectRedis("worker");
