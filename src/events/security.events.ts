import { keyPrefix } from "../lib/namespace";
import { createHash } from "node:crypto";
import { appEvents } from "../lib/events";
import { cacheRedis } from "../cache/connection";
import { logger } from "../lib/logger";
import { AUTH_EVENTS } from "./auth.events";

const FAILED_LOGIN_WINDOW_SECONDS = 15 * 60;
const FAILED_LOGIN_ALERT_THRESHOLD = 5;

const TRACK_FAILED_LOGIN_SCRIPT = `
  local count = redis.call("INCR", KEYS[1])
  if count == 1 then
    redis.call("EXPIRE", KEYS[1], ARGV[1])
  end
  return { count, redis.call("TTL", KEYS[1]) }
`;

interface FailedLoginEvent {
  ip?: string;
}

appEvents.on(AUTH_EVENTS.LOGIN_FAILED, async (data: FailedLoginEvent) => {
  if (!data.ip) return;

  const ipHash = createHash("sha256")
    .update(data.ip)
    .digest("hex")
    .slice(0, 32);

  const counterKey = `${keyPrefix}security:failed-login:${ipHash}`;
  const alertKey = `${keyPrefix}security:failed-login-alert:${ipHash}`;

  try {
    const [attempts, remaining] = await cacheRedis.eval(
        TRACK_FAILED_LOGIN_SCRIPT,
        1,
        counterKey,
        FAILED_LOGIN_WINDOW_SECONDS,
      ) as [number, number];

    if (attempts >= FAILED_LOGIN_ALERT_THRESHOLD) {
      const claimed = await cacheRedis.set(
        alertKey,
        "1",
        "EX",
        Math.max(1, remaining),
        "NX",
      );

      if (claimed === "OK") {
        logger.warn("Repeated failed login attempts from one IP", {
          ipHash,
          attempts,
          windowSeconds: FAILED_LOGIN_WINDOW_SECONDS,
        });
      }
    }
  } catch (error) {
    // The auth limiter still protects the endpoint. This listener is
    // additional security telemetry and must not break authentication flow.
    logger.error("Failed to record failed-login telemetry", {
      ipHash,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
