// Run after the isolated regression suite has created its RBAC fixtures.
// Use only compiled application code, built-in Node APIs and runtime dependencies.
const assert = require("node:assert/strict");
const { randomUUID, randomBytes } = require("node:crypto");
const { readdirSync } = require("node:fs");
const { once } = require("node:events");
require("../dist/lib/testDestination").assertDisposablePostgres(process.env.DATABASE_URL);
assert.equal(process.env.REDIS_HOST, "127.0.0.1");
assert.equal(process.env.REDIS_PORT, "16379");
assert(!readdirSync("dist", { recursive: true }).some(p => /__tests__|\.test\.js$/.test(p)));
delete process.env.GEMINI_API_KEY;
delete process.env.MCP_SERVERS;
Object.assign(process.env, {
  NODE_ENV: "production", PORT: "0", TEST_NAMESPACE: randomUUID(),
  FRONTEND_URL: "http://localhost:5173",
  JWT_ACCESS_SECRET: randomBytes(32).toString("hex"),
  JWT_REFRESH_SECRET: randomBytes(32).toString("hex"),
  EXAMPLE_WEBHOOK_SECRET: randomBytes(32).toString("hex"),
  OPENAI_API_KEY: "",
});
const { server } = require("../dist/server");
const { prisma } = require("../dist/lib/prisma");
const { generateAccessToken } = require("../dist/lib/tokens");
const { cacheRedis } = require("../dist/cache/connection");
const { documentQueue } = require("../dist/queues/document.queue");
const { worker } = require("../dist/queues/document.worker");
const { logger } = require("../dist/lib/logger");
const traceId = randomUUID();
const trace = new Set();
logger.on("data", record => {
  if (record.correlationId === traceId) trace.add(record.message);
});
async function exercise() {
  if (!server.listening) await once(server, "listening");
  if (cacheRedis.status !== "ready") await once(cacheRedis, "ready", { signal: AbortSignal.timeout(5000) });
  await documentQueue.waitUntilReady();
  const base = "http://127.0.0.1:" + server.address().port;
  async function hit(path, status, token, body) {
    const res = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body ? { "Content-Type": "application/json", "X-Correlation-Id": traceId } : {}),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(res.status, status, path + " -> " + res.status);
    return res;
  }
  for (const path of ["/health", "/health/live", "/health/ready"]) await hit(path, 200);
  const spec = await (await hit("/api-docs.json", 200)).json();
  assert.equal(Object.values(spec.paths).flatMap(p => Object.keys(p)).length, 26);
  assert.ok(spec.paths["/auth/permissions"].get);
  for(const path of ["/reviews","/reviews/claim","/reviews/{id}","/reviews/{id}/decision","/reviews/metrics","/memory","/memory/{id}"])
    assert.ok(spec.paths[path]);
  assert(spec.paths["/agent/research"].post && spec.paths["/documents/upload"].post);
  assert.match(await (await hit("/api-docs/", 200)).text(), /swagger-ui/i);
  await hit("/api-docs/swagger-ui-bundle.js", 200);
  for (const path of ["/admin/queues/", "/metrics"]) await hit(path, 401);

  const role = await prisma.role.findUniqueOrThrow({ where: { name: "admin" } });
  const user = await prisma.user.create({ data: {
    email: randomUUID() + "@example.invalid", passwordHash: "disabled",
    roles: { create: { roleId: role.id } },
  } });
  const token = generateAccessToken(user);
  const board = await (await hit("/admin/queues/", 200, token)).text();
  assert.match(board, /<html/i);
  const asset = board.match(/<script[^>]+src="([^"]+\.js[^"]*)"/i)?.[1];
  assert(asset, "Missing dashboard script");
  const script = new URL(asset, base + "/admin/queues/");
  assert.equal(script.origin, base);
  assert.match(script.pathname, /^\/admin\/queues\//);
  await hit(script.pathname, 401);
  await hit(script.pathname, 200, token);
  const queues = await (await hit("/admin/queues/api/queues", 200, token)).text();
  assert.match(queues, /document-processing/);
  assert.match(queues, /dead-letter/);
  const result = await (await hit("/api/v1/documents", 202, token, {
    title: "Smoke", content: "Isolated processing verification",
  })).json();
  const id = result.data.document.id;
  assert.equal(result.data.jobId, id);
  for (let i = 0; i < 100 && !trace.has("queue:job_completed"); i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  for (const event of ["Request received", "document:queued", "queue:job_started", "queue:job_completed"]) {
    assert(trace.has(event), "Missing correlation for " + event);
  }
  const row = await prisma.document.findUniqueOrThrow({ where: { id } });
  assert.equal(row.status, "ready");
  const metrics = await (await hit("/metrics", 200, token)).text();
  assert.match(metrics, /docuchat_documents_processed_total\{status="success"\} 1/);
  assert.match(metrics, /docuchat_active_queue_jobs\{queue="document-processing"\} 0/);
  assert(!metrics.includes(id));
  // Emit the same signal the server handles while a real job is in flight.
  const drain = await prisma.document.create({ data: {
    userId: user.id, title: "Shutdown", content: "drain ".repeat(750),
  } });
  const events = [];
  const stopped = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Worker drain timed out")), 15000);
    logger.on("data", record => {
      if (record.message === "server:stopped") {
        events.push("stopped");
        clearTimeout(timer);
        resolve();
      }
    });
  });
  worker.on("active", job => {
    if (job.id === drain.id) {
      events.push("active");
      process.emit("SIGTERM");
    }
  });
  worker.on("completed", job => {
    if (job.id === drain.id) events.push("completed");
  });
  await documentQueue.add("process-document", { documentId: drain.id, userId: user.id }, { jobId: drain.id });
  await stopped;
  assert.deepEqual(events, ["active", "completed", "stopped"]);
  assert.equal(server.listening, false);
  process.stdout.write("PASS compiled health, Swagger (26), protected Bull Board assets and API, metrics, correlated upload, active job drain\n");
}
exercise().catch(e => {
  process.stderr.write("Smoke failed: " + e.name + " " + (e.message || "").slice(0, 130) + "\n");
  process.exitCode = 1;
}).finally(() => { if (server.listening) process.emit("SIGTERM"); });
