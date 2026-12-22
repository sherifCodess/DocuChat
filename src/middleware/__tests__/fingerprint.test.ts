import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { attachFingerprint } from "../fingerprint";

describe("attachFingerprint", () => {
  it("creates a stable 16-character SHA-256 fingerprint from request attributes", () => {
    const req: any = {
      ip: "192.0.2.10",
      socket: { remoteAddress: "127.0.0.1" },
      get: (name: string) =>
        ({
          "user-agent": "DocuChat-Test",
          "accept-language": "en-US",
          "accept-encoding": "gzip",
        })[name],
    };
    const next = vi.fn();

    attachFingerprint(req, {} as any, next);

    const expected = createHash("sha256")
      .update("192.0.2.10|DocuChat-Test|en-US|gzip")
      .digest("hex")
      .slice(0, 16);

    expect(req.fingerprint).toBe(expected);
    expect(req.fingerprint).toHaveLength(16);
    expect(next).toHaveBeenCalledOnce();
  });

  it("uses safe fallbacks when request attributes are missing", () => {
    const req: any = {
      socket: { remoteAddress: "127.0.0.1" },
      get: () => undefined,
    };

    attachFingerprint(req, {} as any, vi.fn());

    const expected = createHash("sha256")
      .update("127.0.0.1|||")
      .digest("hex")
      .slice(0, 16);

    expect(req.fingerprint).toBe(expected);
  });
});
