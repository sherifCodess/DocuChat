import { keyPrefix } from "../lib/namespace";
import { Request, Response, NextFunction } from "express";
import { cacheRedis } from "../cache/connection";
import { logger } from "../lib/logger";

const WINDOW_SECONDS = 5 * 60;
const UNIQUE_DOCUMENT_THRESHOLD = 50;

const TRACK_DOCUMENT_ACCESS_SCRIPT = `
  local clock = redis.call("TIME")
  local now = clock[1] * 1000 + math.floor(clock[2] / 1000)
  redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", now - ARGV[2] * 1000)
  redis.call("ZADD", KEYS[1], now, ARGV[1])
  redis.call("EXPIRE", KEYS[1], ARGV[2])
  return redis.call("ZCARD", KEYS[1])
`;

export function trackSuspiciousActivity(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const userId = req.user?.id;
  const documentId = req.params.id;

  // Only count successful document reads. Failed authorization, validation,
  // and not-found requests must not inflate the user's access count.
  res.once("finish", () => {
    if (
      !userId ||
      !documentId ||
      res.statusCode < 200 ||
      res.statusCode >= 300
    ) {
      return;
    }

    if (typeof documentId === "string") {
      void recordDocumentAccess(userId, documentId, req.fingerprint);
    }
  });

  next();
}

async function recordDocumentAccess(
  userId: string,
  documentId: string,
  fingerprint?: string,
): Promise<void> {
  const key = keyPrefix + "security:document-access:" + userId;
  const alertKey = keyPrefix + "security:document-access-alert:" + userId;

  try {
    const count = Number(
      await cacheRedis.eval(
        TRACK_DOCUMENT_ACCESS_SCRIPT,
        1,
        key,
        documentId,
        WINDOW_SECONDS,
      ),
    );

    if (count >= UNIQUE_DOCUMENT_THRESHOLD) {
      const claimed = await cacheRedis.set(
        alertKey,
        "1",
        "EX",
        WINDOW_SECONDS,
        "NX",
      );

      if (claimed === "OK") {
        logger.warn("Suspicious document access volume detected", {
          userId,
          uniqueDocuments: count,
          threshold: UNIQUE_DOCUMENT_THRESHOLD,
          windowSeconds: WINDOW_SECONDS,
          fingerprint,
        });
      }
    }
  } catch (error) {
    // Telemetry is best-effort. A Redis telemetry outage must not turn a
    // successful, authorized document read into a failed API response.
    logger.error("Failed to record document access telemetry", {
      userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
