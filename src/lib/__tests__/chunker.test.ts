import { describe, it, expect } from "vitest";
import { chunkDocument, estimateTokens } from "../chunker";

describe("recursive document chunking", () => {
  it.each(["line. ".repeat(900), "x".repeat(5000), "a\n\nb\n".repeat(900), "a" + "😀".repeat(2300)])(
    "preserves text, offsets, overlap and the maximum for case %#", text => {
      const chunks = chunkDocument(text);
      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks).toEqual(chunkDocument(text));
      expect(chunks[0].startChar).toBe(0);
      expect(chunks.at(-1)?.endChar).toBe(text.length);
      chunks.forEach((chunk, i) => {
        expect(chunk.text).toEqual(text.slice(chunk.startChar, chunk.endChar));
        expect(chunk.index).toBe(i);
        expect(chunk.tokenEstimate).toBeLessThanOrEqual(500);
        expect(chunk.tokenEstimate).toBeGreaterThanOrEqual(50);
        if (i) expect(estimateTokens(text.slice(chunk.startChar, chunks[i-1].endChar))).toBeGreaterThanOrEqual(50);
      });
    });
  it("preserves short notes, respects paragraph boundaries and emits no empty chunks", () => {
    expect(chunkDocument("just a few words").map(c => c.text)).toEqual(["just a few words"]);
    expect(chunkDocument("   ")).toEqual([]);
    expect(chunkDocument("a".repeat(900) + "\n\n" + "b ".repeat(800))[0].endChar).toBe(902);
    expect(estimateTokens("12345")).toBe(2);
    expect(() => chunkDocument("x", { overlapTokens: 500 })).toThrow();
  });
});
