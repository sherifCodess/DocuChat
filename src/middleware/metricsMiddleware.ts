import type { RequestHandler } from "express";
import { duration, requests } from "../lib/metrics";

// Use route templates, never raw paths, query strings, IDs or client headers.
export const metricsMiddleware: RequestHandler = (req, res, next) => {
  const start = process.hrtime.bigint();
  const method = ["GET", "POST", "PATCH", "DELETE", "OPTIONS", "HEAD"].includes(req.method)
    ? req.method : "OTHER";
  const prefix = req.path.match(/^\/api\/v1\/(documents|auth|admin|conversations|agent)(?=\/|$)/)?.[0]
    ?? (req.path.startsWith("/webhooks/") ? "/webhooks" : "");
  res.once("finish", () => {
    const path = typeof req.route?.path === "string"
      ? prefix + req.route.path : "unmatched";
    requests.inc({ method, path, status_code: String(res.statusCode) });
    duration.observe({ method, path }, Number(process.hrtime.bigint() - start) / 1e9);
  });
  next();
};
