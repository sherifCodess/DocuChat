import { createHash } from "node:crypto";
import { Request, Response, NextFunction } from "express";

declare global {
  namespace Express {
    interface Request {
      fingerprint?: string;
    }
  }
}

export function attachFingerprint(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  const components = [
    req.ip ?? req.socket.remoteAddress ?? "unknown",
    req.get("user-agent") ?? "",
    req.get("accept-language") ?? "",
    req.get("accept-encoding") ?? "",
  ];

  req.fingerprint = createHash("sha256")
    .update(components.join("|"))
    .digest("hex")
    .slice(0, 16);

  next();
}
