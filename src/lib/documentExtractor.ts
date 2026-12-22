import { Worker } from "node:worker_threads";
import { config } from "./config";

export interface Extracted { text: string; pages: number[] }

export async function extractText(format: string, bytes: Uint8Array, deadlineMs = 25000): Promise<Extracted> {
  const limit = config.MAX_EXTRACTED_CHARS;
  if (!limit) throw new Error("Extraction disabled");
  if (format !== "pdf") {
    const text = new TextDecoder("utf8", { fatal: true }).decode(bytes);
    if (text.length > limit * 2 || [...text].length > limit || !text.trim() || text.includes("\0")) throw new Error("Invalid text");
    return { text, pages: [] };
  }
  // Isolate parser CPU, heap and diagnostics from the queue heartbeat and logs.
  return new Promise((resolve, reject) => {
    const worker = new Worker(require.resolve("./pdf-worker.cjs"), {
      workerData: { bytes, limit, maxPages: config.MAX_PDF_PAGES },
      resourceLimits: { maxOldGenerationSizeMb: 256 }, stdout: true, stderr: true, env: {},
    });
    worker.stdout.resume();
    worker.stderr.resume();
    const fail = () => reject(new Error("PDF extraction failed"));
    const timer = setTimeout(() => { fail(); void worker.terminate(); }, deadlineMs);
    worker.once("message", data => { resolve(data); void worker.terminate(); });
    worker.once("error", fail);
    worker.once("exit", () => { clearTimeout(timer); fail(); });
  });
}
