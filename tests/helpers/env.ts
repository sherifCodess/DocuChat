import { randomBytes, randomUUID } from "node:crypto";
import { assertTestDatabase, assertTestRedis } from "./isolation";

// Never inherit application credentials or load .env files in test workers.
process.env.NODE_ENV = "test";
for (const key of Object.keys(process.env)) {
  if (/^(GEMINI_|REDIS_(TLS|USERNAME|PASSWORD))/.test(key)) delete process.env[key];
}
// Exercise the original lower per-input daily cap in the Week 5 suite.
process.env.GEMINI_EMBEDDING_LIMITS = "80,24000,24";
delete process.env.MCP_SERVERS;
process.env.GEMINI_FREE_TIER_ONLY = "false";
process.env.MAX_UPLOAD_BYTES = "15000000";
process.env.MAX_EXTRACTED_CHARS = "300000";
process.env.MAX_PDF_PAGES = "300";
process.env.REDIS_HOST ??= "127.0.0.1";
process.env.REDIS_PORT ??= "16379";
assertTestDatabase();
assertTestRedis(process.env.REDIS_HOST, process.env.REDIS_PORT);
process.env.TEST_NAMESPACE = randomUUID();
process.env.JWT_ACCESS_SECRET = randomBytes(32).toString("hex");
process.env.JWT_REFRESH_SECRET = randomBytes(32).toString("hex");
process.env.EXAMPLE_WEBHOOK_SECRET = randomBytes(32).toString("hex");
process.env.OPENAI_API_KEY = "test-only";
process.env.FRONTEND_URL = "http://localhost:5173";
