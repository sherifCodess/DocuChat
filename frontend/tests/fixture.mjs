// Test-only provider. Import the compiled backend after validating both destinations.
import { randomUUID, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import process from "node:process";
import console from "node:console";
const require = createRequire(import.meta.url);
const { assertDisposablePostgres } = require("../../dist/lib/testDestination");
assertDisposablePostgres(process.env.DATABASE_URL);
if (
  process.env.REDIS_HOST !== "127.0.0.1" ||
  process.env.REDIS_PORT !== "16379" ||
  process.env.DOCUCHAT_E2E !== "isolated"
)
  throw Error("Isolated opt-in required");
delete process.env.GEMINI_API_KEY;
delete process.env.MCP_SERVERS;
Object.assign(process.env, {
  NODE_ENV: "test",
  JWT_EXPIRES_IN: "90s",
  TEST_NAMESPACE: randomUUID(),
  FRONTEND_URL: "http://127.0.0.1:4173",
  GEMINI_FREE_TIER_ONLY: "false",
  JWT_ACCESS_SECRET: randomBytes(32).toString("hex"),
  JWT_REFRESH_SECRET: randomBytes(32).toString("hex"),
});
const { routes } = require("../../dist/ai/routes");
const { prisma } = require("../../dist/lib/prisma");
const app = require("../../dist/app").default;
const { maintenance } = require("../../dist/queues/maintenance");
const usage = { input: 10, output: 8 };
const provider = {
  name: "synthetic-browser",
  inputPerMillion: 0,
  outputPerMillion: 0,
  upperBound: () => usage,
  execute: async ({ messages, texts, json, tools }) => {
    if (texts)
      return {
        usage,
        embeddings: texts.map((text, index) => {
          const vector = Array(1536).fill(0);
          vector[0] = 1;
          if (/uncertain/i.test(text)) vector[1] = 2;
          return { index, vector };
        }),
      };
    if (json)
      return {
        usage,
        content: JSON.stringify([
          { type: "PREFERENCE", content: "Prefers short research notes." },
        ]),
      };
    if (tools)
      return {
        usage,
        calls: messages.some((m) => m.role === "tool")
          ? [
              {
                name: "final_answer",
                id: "final",
                arguments: {
                  answer: "The station stores 17 lanterns.",
                  sources: ["Prism.txt"],
                  confidence: "high",
                },
              },
            ]
          : [
              {
                name: "search_documents",
                id: "find",
                arguments: { query: "lanterns" },
              },
            ],
      };
    return {
      usage,
      content:
        "Prism Station stores **17 turquoise lanterns** in the western tower [Source 1].",
    };
  },
};
for (const task of ["chat", "memory", "agent", "summary", "embedding"])
  routes[task] = [{ ...provider, profile: "synthetic-v1" }];
async function start() {
  const role = await prisma.role.findUniqueOrThrow({
    where: { name: "admin" },
  });
  if (!process.env.REVIEW_FIXTURE) throw Error("Missing fixture");
  const email = "review-" + process.env.REVIEW_FIXTURE + "@example.invalid";
  const password = process.env.REVIEW_FIXTURE + "T1";
  const passwordHash = await require("bcryptjs").hash(password, 10);
  await prisma.user.create({
    data: { email, passwordHash, roles: { create: { roleId: role.id } } },
  });

  const member = await prisma.role.findUniqueOrThrow({
    where: { name: "member" },
  });
  await prisma.user.create({
    data: {
      id: process.env.REVIEW_FIXTURE,
      email: "expiry-" + process.env.REVIEW_FIXTURE + "@example.invalid",
      passwordHash,
      roles: { create: { roleId: member.id } },
    },
  });
  maintenance();
  app.listen(3000, "127.0.0.1");
}
start().catch(() => {
  console.error("Check the isolated database migrations and test RBAC setup.");
  process.exit(1);
});
