import { randomUUID } from "node:crypto";
import type { Store } from "express-rate-limit";
import { cacheRedis } from "../cache/connection";

// Server time keeps instances in sync. Rejections never extend the expiry.
// Members are unique even when several requests arrive in one millisecond.
const increment = `
  local clock = redis.call("TIME")
  local now = clock[1] * 1000 + math.floor(clock[2] / 1000)
  local window = tonumber(ARGV[1])
  local limit = tonumber(ARGV[2])
  redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", now - window)
  local count = redis.call("ZCARD", KEYS[1])
  if count < limit then
    redis.call("ZADD", KEYS[1], now, ARGV[3])
    redis.call("PEXPIRE", KEYS[1], window)
  end
  local offset = math.max(0, count - limit)
  local first = redis.call("ZRANGE", KEYS[1], offset, offset, "WITHSCORES")
  return { count + 1, first[2] + window - now }
`;

export class RateLimitStoreUnavailableError extends Error {
  constructor(cause: unknown) {
    super("The rate-limit store is unavailable", { cause });
    this.name = "RateLimitStoreUnavailableError";
  }
}

export class SlidingWindowStore implements Store {
  readonly localKeys = false;
  constructor(readonly prefix: string, private readonly windowMs: number) {}

  // The limit is transport metadata. A tier change must not reset the user's quota.
  private parse(key: string) {
    const split = key.indexOf("|");
    const limit = Number(key.slice(0, split));
    if (split < 1 || !Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid quota");
    return { redisKey: this.prefix + key.slice(split + 1), limit };
  }

  async increment(key: string) {
    const { redisKey, limit } = this.parse(key);
    try {
      const [totalHits, remainingMs] = await cacheRedis.eval(
        increment, 1, redisKey, this.windowMs, limit, randomUUID(),
      ) as [number, number];
      return { totalHits, resetTime: new Date(Date.now() + remainingMs) };
    } catch (cause) {
      throw new RateLimitStoreUnavailableError(cause);
    }
  }

  async decrement(key: string) {
    await cacheRedis.zpopmax(this.parse(key).redisKey, 1);
  }
  async resetKey(key: string) {
    await cacheRedis.del(this.parse(key).redisKey);
  }
}
