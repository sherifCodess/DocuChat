// Week 4 estimates are independent of any provider tokenizer. Offsets are UTF-16.
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

export interface Chunk {
  text: string;
  index: number;
  tokenEstimate: number;
  startChar: number;
  endChar: number;
}

const boundaries = [/\n\n+/g, /\n/g, /[.?!]\s+/g, /\s+/g];

function splitAt(window: string, minimum: number, level = 0): number {
  if (level === boundaries.length) return window.length;
  let cut = 0;
  for (const match of window.matchAll(boundaries[level])) cut = match.index + match[0].length;
  return cut >= minimum ? cut : splitAt(window, minimum, level + 1);
}

export function chunkDocument(text: string, options: {
  maxTokens?: number; overlapTokens?: number; minChunkTokens?: number;
} = {}): Chunk[] {
  const { maxTokens = 500, overlapTokens = 50, minChunkTokens = 50 } = options;
  if (![maxTokens, overlapTokens, minChunkTokens].every(Number.isSafeInteger)
      || minChunkTokens < 1 || overlapTokens < 0 || maxTokens < minChunkTokens + overlapTokens) {
    throw new RangeError("Invalid chunk bounds");
  }
  const chunks: Chunk[] = [];
  const overlap = overlapTokens * 4;
  const width = maxTokens * 4;
  let startChar = 0;
  while (startChar < text.length) {
    const window = text.slice(startChar, startChar + width);
    let endChar = startChar + (window.length + startChar === text.length
      ? window.length : splitAt(window, overlap + minChunkTokens * 4));
    // Never break a surrogate pair. Reserve space for a meaningful last chunk.
    const remaining = text.length - endChar;
    if (remaining && remaining + overlap < minChunkTokens * 4) {
      endChar = text.length - minChunkTokens * 4 + overlap;
    }
    if (/[\uDC00-\uDFFF]/.test(text.charAt(endChar))) endChar--;
    const part = text.slice(startChar, endChar);
    // A valid short note must not disappear when it is the only chunk.
    if (part.trim()) chunks.push({ text: part, startChar, endChar, index: chunks.length, tokenEstimate: estimateTokens(part) });
    if (endChar >= text.length) break;
    startChar = endChar - overlap;
    if (/[\uDC00-\uDFFF]/.test(text.charAt(startChar))) startChar--;
  }
  return chunks;
}
