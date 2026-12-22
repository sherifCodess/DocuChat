import { Request, type RequestHandler } from "express";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { createHash } from "node:crypto";
import { keyPrefix } from "../lib/namespace";
import { verifyRefreshToken } from "../lib/tokens";
import { SlidingWindowStore, RateLimitStoreUnavailableError } from "./slidingWindowStore";
export { RateLimitStoreUnavailableError };

type Tier = "free" | "pro" | "enterprise";

const tierLimits: Record<Tier, number> = {
  free: 100,
  pro: 500,
  enterprise: 2000,
};

const tierUploadLimits: Record<Tier, number> = {
  free: 5,
  pro: 50,
  enterprise: 500,
};

const tierChatLimits: Record<Tier, number> = {
  free: 10,
  pro: 30,
  enterprise: 100,
};

function getTierLimit(
  req: Request,
  limits: Record<Tier, number>,
): number {
  const tier = req.user?.tier?.toLowerCase() as Tier | undefined;
  return tier && Object.hasOwn(limits, tier) ? limits[tier] : limits.free;
}

function clientIp(req: Request): string {
  return ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? "127.0.0.1");
}

function createLimiter(options: {
  prefix: string;
  windowMs: number;
  limit: number | ((req: Request) => number);
  keyGenerator?: (req: Request) => string;
}): RequestHandler {
  const { limit, prefix, windowMs } = options;
  return rateLimit({
    windowMs,
    limit,
    store: new SlidingWindowStore(keyPrefix + prefix, windowMs),
    keyGenerator: req => {
      const quota = typeof limit === "number" ? limit : limit(req);
      return quota + "|" + (options.keyGenerator ?? clientIp)(req);
    },
    standardHeaders: "draft-6",
    legacyHeaders: false,
    passOnStoreError: false,
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        error: {
          code: "RATE_LIMIT_EXCEEDED",
          message: "Too many requests. Please try again later.",
        },
      });
    },
  });

}

// IP quotas apply before registration and login.
export const authLimiter = createLimiter({
  prefix: "rl:auth:",
  windowMs: 15 * 60 * 1000,
  limit: 10,
});

// Authenticated API quotas are keyed by the verified user ID, not IP.
export const apiLimiter = createLimiter({
  prefix: "rl:api:",
  windowMs: 15 * 60 * 1000,
  limit: (req) => getTierLimit(req, tierLimits),
  keyGenerator: (req) => {
    if (!req.user?.id) {
      throw new Error("Authenticated API limiter requires a user ID");
    }
    return `user:${req.user.id}`;
  },
});

export const uploadLimiter = createLimiter({
  prefix: "rl:upload:",
  windowMs: 60 * 60 * 1000,
  limit: (req) => getTierLimit(req, tierUploadLimits),
  keyGenerator: (req) => {
    if (!req.user?.id) {
      throw new Error("Upload limiter requires an authenticated user ID");
    }
    return `user:${req.user.id}`;
  },
});

export const chatLimiter = createLimiter({
  prefix: "rl:chat:",
  windowMs: 60 * 1000,
  limit: (req) => getTierLimit(req, tierChatLimits),
  keyGenerator: (req) => {
    if (!req.user?.id) {
      throw new Error("Chat limiter requires an authenticated user ID");
    }
    return `user:${req.user.id}`;
  },
});

// Refresh attempts cannot consume the separate logout budget.
export const refreshLimiter = createLimiter({
  prefix: "rl:refresh:", windowMs: 15 * 60 * 1000, limit: 60,
});

function sessionKey(req: Request) {
  const token = req.body?.refreshToken;
  if (typeof token !== "string" || token.length > 4096) return;
  try {
    if (verifyRefreshToken(token).type === "refresh") {
      return "session:" + createHash("sha256").update(token).digest("hex");
    }
  } catch { /* Invalid submissions share the IP quota. */ }
}

const logoutWindow = 60_000;
const logoutQuota = createLimiter({
  prefix: "rl:logout:", windowMs: logoutWindow, limit: 10,
  keyGenerator: req => sessionKey(req) ?? clientIp(req),
});
// A valid session must still be revocable during a Redis outage.
const localLogout = rateLimit({
  windowMs: logoutWindow, limit: 10,
  keyGenerator: req => sessionKey(req)!,
  standardHeaders: "draft-6", legacyHeaders: false,
  message: { success: false, error: { code: "RATE_LIMIT_EXCEEDED", message: "Retry shortly." } },
});
export const logoutLimiter: RequestHandler = (req, res, next) => {
  logoutQuota(req, res, error => {
    if (error instanceof RateLimitStoreUnavailableError && sessionKey(req)) {
      return localLogout(req, res, next);
    }
    next(error);
  });
};
