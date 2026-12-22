const { parentPort, workerData } = require("node:worker_threads");
async function parse() {
  const { bytes, limit, maxPages } = workerData;
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await getDocument({ data: new Uint8Array(bytes), stopAtErrors: true,
    useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
  if (!maxPages || doc.numPages > maxPages) throw new Error("Page limit");
  let text = "";
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    if (i > 1) text += "\n\n";
    pages.push(text.length);
    const stream = page.streamTextContent();
    for await (const batch of stream) {
      for (const item of batch.items) {
        if (typeof item.str !== "string") continue;
        text += item.str.replace(/[ \t]+/g, " ") + (item.hasEOL ? "\n" : " ");
        if (text.length > limit * 2 + 1) throw new Error("Text limit");
      }
    }
    text = text.trimEnd();
    page.cleanup();
  }
  if (!text.trim() || text.includes("\0") || [...text].length > limit) throw new Error("No usable text");
  parentPort.postMessage({ text: text.trimEnd(), pages });
}
parse().catch(() => process.exit(1));
