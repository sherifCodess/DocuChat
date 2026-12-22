import Busboy from "busboy";
import type { Request, RequestHandler } from "express";
import { config } from "../lib/config";
import { AppError, ValidationError } from "../lib/errors";
import { cleanText } from "./sanitize";

export interface Upload { filename: string; format: "pdf" | "text" | "markdown"; bytes: Buffer }

// Keep the admission slot through persistence, including requests with no Content-Length.
let active = 0;
export const uploadCapacity: RequestHandler = (req, res, next) => {
  if (active >= 2) {
    // Drain a bounded request before responding so clients see 503 instead of ECONNRESET.
    const busy = () => {
      res.set("Retry-After", "2");
      next(new AppError("Upload capacity reached", 503, "UPLOAD_BUSY"));
    };
    if (req.readableEnded) return busy();
    let received = 0;
    req.on("data", chunk => {
      received += chunk.length;
      if (received > config.MAX_UPLOAD_BYTES + 16384) req.destroy();
    });
    req.once("end", busy);
    req.resume();
    return;
  }
  active++;
  let released = false;
  const release = () => { if (!released) { released = true; active--; } };
  res.once("close", release);
  res.once("finish", release);
  next();
};

export function parseUpload(req: Request) {
  const limit = config.MAX_UPLOAD_BYTES;
  if (!limit || !config.MAX_EXTRACTED_CHARS || !config.MAX_PDF_PAGES) {
    throw new AppError("Upload limits not configured", 503, "UPLOAD_DISABLED");
  }
  if (!req.is("multipart/form-data")) throw new AppError("Expected multipart data", 415, "UNSUPPORTED_MEDIA");
  return new Promise<Upload>((resolve, reject) => {
    const bad = () => new ValidationError("Expected one valid file");
    const large = () => new AppError("Upload too large", 413, "PAYLOAD_TOO_LARGE");
    let parser: ReturnType<typeof Busboy>;
    try {
      parser = Busboy({ headers: req.headers, preservePath: true, defParamCharset: "utf8",
        limits: { files: 1, fields: 0, parts: 2, fileSize: limit + 1 } });
    } catch { reject(bad()); return; }
    let result: Upload | undefined;
    function abort(error: Error) {
      reject(error);
      req.unpipe(parser);
      req.resume();
      parser.destroy();
    }
    let received = 0;
    req.on("data", b => {
      received += b.length;
      if (received > limit + 16384) abort(large());
    });
    req.once("aborted", () => abort(bad()));
    parser.on("error", () => reject(bad()));
    for (const event of ["partsLimit", "filesLimit", "fieldsLimit"]) parser.on(event, () => reject(bad()));
    parser.on("file", (field, stream, { filename, mimeType }) => {
      stream.on("error", () => reject(bad()));
      if (!filename) { stream.resume(); reject(bad()); return; }
      const format = /\.pdf$/i.test(filename) ? "pdf" : /\.md$/i.test(filename) ? "markdown"
        : /\.txt$/i.test(filename) ? "text" : undefined;
      if (field !== "file" || !filename || filename.length > 255 || /[\\/:\x00-\x1f\x7f]/.test(filename)
        || cleanText(filename) !== filename || !format ||
        !(format === "pdf" ? mimeType === "application/pdf" :
          mimeType === "text/plain" || (format === "markdown" && mimeType === "text/markdown"))) {
        stream.resume();
        reject(new AppError("Unsupported file", 415, "UNSUPPORTED_MEDIA"));
        return;
      }
      const parts: Buffer[] = [];
      stream.once("limit", () => reject(large()));
      stream.on("data", data => parts.push(data));
      stream.once("end", () => {
        const bytes = Buffer.concat(parts);
        if (!bytes.length || (format === "pdf") !== (bytes.subarray(0,5).toString() === "%PDF-")) return reject(bad());
        if (format !== "pdf") {
          try {
            if (bytes.length > config.MAX_EXTRACTED_CHARS * 4 + 3) return reject(large());
            const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            if ([...text].length > config.MAX_EXTRACTED_CHARS) return reject(large());
            if (!text.trim() || /[\x00-\x08\x0b\x0e-\x1f]/.test(text)) return reject(bad());
          } catch { return reject(bad()); }
        }
        result = { filename, format, bytes };
      });
    });
    parser.once("close", () => result ? resolve(result) : reject(bad()));
    req.pipe(parser);
  });
}
