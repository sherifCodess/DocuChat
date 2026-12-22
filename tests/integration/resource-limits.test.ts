import { it, expect, beforeAll } from "vitest";
import { extractText } from "../../src/lib/documentExtractor";
import { config } from "../../src/lib/config";
import { resetDatabase } from "../helpers/setup";
import { createAndLogin, bearer } from "../helpers/auth";
import app from "../../src/app";
import request from "supertest";

beforeAll(resetDatabase);
function pdf(pages: number) {
  const data = "BT /F1 12 Tf 20 50 Td (hello) Tj ET";
  let body = "%PDF-1.4\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [" + Array.from({ length: pages }, (_, i) => (i+5)+" 0 R").join(" ") + "] /Count " + pages + " >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length "+data.length+" >>\nstream\n"+data+"\nendstream",
    ...Array(pages).fill("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>"),
  ];
  let table = "xref\n0 "+(objects.length+1)+"\n0000000000 65535 f \n";
  objects.forEach((value,i) => {
    table += String(body.length).padStart(10,"0") + " 00000 n \n";
    body += (i+1) + " 0 obj\n" + value + "\nendobj\n";
  });
  return Buffer.from(body + table + "trailer\n<< /Size "+(objects.length+1)+" /Root 1 0 R >>\nstartxref\n" + body.length + "\n%%EOF");
}
it("bounds extraction separately from the upload byte cap", async () => {
  expect(config.MAX_UPLOAD_BYTES).toBe(15000000);
  expect((await extractText("text", Buffer.alloc(300000,65))).text.length).toBe(300000);
  await expect(extractText("markdown", Buffer.alloc(300001,65))).rejects.toThrow();
  await expect(extractText("pdf", Buffer.from("%PDF-invalid"))).rejects.toThrow();
  await expect(extractText("pdf", pdf(1),1)).rejects.toThrow();
  expect((await extractText("pdf",pdf(300))).pages.length).toBe(300);
  await expect(extractText("pdf",pdf(301))).rejects.toThrow();
},60000);
it("bounds concurrent multipart ingestion including exactly 15 MB",async () => {
  const { accessToken } = await createAndLogin("limits@example.test");
  const upload = (n: number) => {
    const buf = Buffer.alloc(n,32);
    pdf(1).copy(buf);
    return request(app).post("/api/v1/documents/upload").set(bearer(accessToken)).attach("file",buf,"a.pdf");
  };
  await upload(15000001).expect(413);
  const before = process.resourceUsage().maxRSS;
  const results = await Promise.all([upload(15000000),upload(15000000),upload(15000000)]);
  expect(results.some(r=>r.status===202)).toBe(true);
  expect(results.every(r=>r.status===202 || (r.status===503 && r.body.error.code==="UPLOAD_BUSY"))).toBe(true);
  console.info("Resource check KiB", before, process.resourceUsage().maxRSS, results.map(r=>r.status));
},60000);
