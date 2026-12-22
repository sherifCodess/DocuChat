import { z } from "zod";
import { quotaFields } from "../ai/limits";
import { isIP } from "node:net";
import dotenv from "dotenv";
import { assertDisposablePostgres } from "./testDestination";

// Load .env file into process.env
if (!process.env.TEST_NAMESPACE && process.env.NODE_ENV !== "test") dotenv.config({ quiet: true });
if (process.env.TEST_NAMESPACE || process.env.NODE_ENV === "test") assertDisposablePostgres(process.env.DATABASE_URL);
if (process.env.TEST_NAMESPACE && (
    process.env.REDIS_HOST !== "127.0.0.1" || process.env.REDIS_PORT !== "16379")) {
  throw new Error("Isolated test configuration required");
}

// Define the schema: every env var your app needs
const lifetime = z.string().regex(/^[1-9]\d{0,5}[smhd]$/);
const host = z.string().refine(s => !!isIP(s) || (s.length<=253 &&
  s.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))));
const port = z.string().regex(/^[1-9]\d{0,4}$/).transform(Number).refine(n=>n<=65535);
const tls = z.enum(["true","false"]).default("false").transform(s=>s==="true");
const credential = z.string().min(1).optional();
export function validRedis(h:string, encrypted:boolean, user?:string,password?:string) {
  if (user && !password) return false;
  return ["localhost","127.0.0.1","::1"].includes(h) || (encrypted && !!password);
}
const envSchema = z.object({
  // Server
  NODE_ENV: z
    .enum(["development", "production", "test"]),
  PORT: z.coerce.number().default(3000),
  DEPLOYMENT_PROFILE: z.enum(["continuous", "portfolio"]).default("continuous"),
  RESEARCH_ENABLED: z.enum(["true","false"]).default("true").transform(value => value === "true"),

  BACKEND_URL: z.string().url().refine(value => {
    try { return /^https?:/.test(value) && new URL(value).origin === value; }
    catch { return false; }
  }).optional(),
  FRONTEND_URL: z.string().url().refine(value => {
    try { return /^https?:/.test(value) && new URL(value).origin === value; }
    catch { return false; }
  }).optional(),
  // Database
  DATABASE_URL: z.string().url().regex(/^postgres(ql)?:\/\//),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().max(15_000_000).default(15_000_000),
  MAX_EXTRACTED_CHARS: z.coerce.number().int().positive().max(300_000).default(300_000),
  MAX_PDF_PAGES: z.coerce.number().int().positive().max(300).default(300),
  HITL_CONFIDENCE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.6),
  ...quotaFields,
  GEMINI_DEMO_USER_IDS: z.string().transform(v=>v.split(","))
    .pipe(z.array(z.union([z.string().cuid(),z.string().uuid()])).max(50)).default([]),
  GEMINI_LEDGER_ID: z.string().uuid().optional(),
  GEMINI_LEDGER_HOST: host.optional(),
  GEMINI_LEDGER_PORT: port.optional(),
  GEMINI_LEDGER_TLS: tls,
  GEMINI_LEDGER_USERNAME: credential,
  GEMINI_LEDGER_PASSWORD: credential,
  GEMINI_API_KEY: z.string().trim().min(1).optional(),
  GEMINI_FREE_TIER_ONLY: z.enum(["true","false"]).default("false"),
  GEMINI_QUOTA_GROUP: z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/).default("docuchat"),
  MCP_SERVERS: z.string().optional(),

  // Authentication
  JWT_ACCESS_SECRET: z
    .string()
    .min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
  JWT_REFRESH_SECRET: z
    .string()
    .min(32, "JWT_REFRESH_SECRET must be at least 32 characters"),
  JWT_EXPIRES_IN: lifetime.default("15m"),
  REFRESH_TOKEN_EXPIRES_IN: lifetime.default("7d"),

  // OpenAI (needed from Week 4 onward)
  OPENAI_API_KEY: z.string().optional(),
  // Webhooks (Day 4)
  EXAMPLE_WEBHOOK_SECRET: z.string().min(1).optional(),

  // Redis (needed from Week 3 onward)
  REDIS_HOST: host.default("localhost"),
  REDIS_PORT: port.default(6379),
  REDIS_USERNAME: credential,
  REDIS_PASSWORD: credential,
  REDIS_TLS: tls,
}).refine(e=>validRedis(e.REDIS_HOST,e.REDIS_TLS,e.REDIS_USERNAME,e.REDIS_PASSWORD),{
  message:"Managed Redis requires authentication and TLS",
}).refine(e=> !e.GEMINI_LEDGER_HOST || (!!e.GEMINI_LEDGER_PORT && e.GEMINI_LEDGER_PORT!==16379 &&
  validRedis(e.GEMINI_LEDGER_HOST,e.GEMINI_LEDGER_TLS,e.GEMINI_LEDGER_USERNAME,e.GEMINI_LEDGER_PASSWORD)),{
  message:"Invalid ledger endpoint",
}).refine(e=>e.GEMINI_FREE_TIER_ONLY!=="true" || !e.GEMINI_API_KEY ||
  (!!e.GEMINI_LEDGER_ID && !!e.GEMINI_LEDGER_HOST && !e.MCP_SERVERS),{
  message:"Restricted demonstration requires a dedicated ledger and local tools",
}).refine(env => env.JWT_ACCESS_SECRET !== env.JWT_REFRESH_SECRET, {
  message: "Signing keys must differ",
}).refine(env => env.NODE_ENV !== "production" || !!env.FRONTEND_URL, {
  message: "A production frontend origin is required",
});

// Validate process.env against the schema
const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  // Configuration precedes logger initialization. Emit field names only.
  process.stderr.write(JSON.stringify({ level: "error", message: "Invalid configuration",
    fields: parsed.error.issues.map(issue => issue.path.join(".") || "environment") }) + "\n");
  process.exit(1); // Crash immediately, do not start
}

export const config = parsed.data;
