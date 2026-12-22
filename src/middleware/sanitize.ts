import type { RequestHandler } from "express";
import xss from "xss";

export function cleanText(value: string) {
  return xss(value, { whiteList: {}, stripIgnoreTag: true, stripIgnoreTagBody: ["script", "style"] });
}

// Clean display text only. Keep documents, code, messages, credentials,
// identity fields and signed webhook bytes unchanged.
export const sanitizeInput: RequestHandler = (req, _res, next) => {
  if (req.body && !Buffer.isBuffer(req.body) && typeof req.body.title === "string") {
    req.body.title = cleanText(req.body.title).trim();
  }
  if (req.body && typeof req.body.roleName === "string" &&
      cleanText(req.body.roleName) !== req.body.roleName) {
    _res.status(400).json({ success: false, error: {
      code: "VALIDATION_ERROR", message: "Invalid role name",
    } });
    return;
  }
  const query = req.query;
  if (typeof query.search === "string") {
    Object.defineProperty(req, "query", {
      configurable: true, writable: true, enumerable: true,
      value: { ...query, search: cleanText(query.search) },
    });
  }
  next();
};
