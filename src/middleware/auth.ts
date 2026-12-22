import { Request, Response, NextFunction } from "express";
import { prisma } from "../lib/prisma";
import { verifyAccessToken } from "../lib/tokens";
import { config } from "../lib/config";
import { AppError } from "../lib/errors";
import { catchUpPortfolio } from "../queues/portfolio";

// Extend Express Request to include user
declare global {
  namespace Express {
    interface Request {
      user?: { id: string; role: string; tier: string };
    }
  }
}

function unauthorized(res: Response, message: string) {
  return res.status(401).json({
    success: false,
    error: { code: "UNAUTHORIZED", message },
  });
}

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;

  if (!header || !header.startsWith("Bearer ")) {
    return unauthorized(res, "No token provided");
  }

  const token = header.split(" ")[1];

  let payload;
  try {
    payload = verifyAccessToken(token);

    // Make sure it's an access token, not a refresh token
    if (payload.type !== "access") {
      return unauthorized(res, "Invalid token type");
    }


  } catch (error: any) {
    if (error.name === "TokenExpiredError") {
      return unauthorized(res, "Token expired");
    }
    return unauthorized(res, "Invalid token");
  }
  const account = await prisma.user.findFirst({
    where: { id: payload.sub, deletedAt: null, isActive: true },
    select: { tier: true },
  });
  if (!account) return unauthorized(res, "User not found or inactive");
  // After host suspension, finish overdue maintenance before serving private data.
  if (config.DEPLOYMENT_PROFILE === "portfolio") {
    try {
      await catchUpPortfolio();
    } catch {
      return next(new AppError("Maintenance unavailable", 503, "MAINTENANCE_UNAVAILABLE"));
    }
  }
  req.user = { id: payload.sub, role: payload.role, tier: account.tier };
  next();
}
