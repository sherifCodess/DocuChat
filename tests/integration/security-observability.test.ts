import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import app from "../../src/app";
import { cacheRedis } from "../../src/cache/connection";
import { prisma } from "../../src/lib/prisma";
import { detectPromptInjection } from "../../src/lib/promptSanitizer";
import { resetDatabase } from "../helpers/setup";
import { createAndLogin, bearer } from "../helpers/auth";

describe("Week 3 HTTP contracts", () => {
  beforeEach(resetDatabase);

  it("applies API headers, frontend preflights and rejects unexpected origins", async () => {
    const live = await request(app).get("/health/live").expect(200);
    expect(live.body.uptime).toBeGreaterThan(0);
    expect(live.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(live.headers["x-content-type-options"]).toBe("nosniff");
    expect(live.headers["strict-transport-security"]).toContain("max-age");
    const origin = process.env.FRONTEND_URL!;
    const preflight = await request(app).options("/api/v1/documents")
      .set("Origin", origin).set("Access-Control-Request-Method", "POST").expect(204);
    expect(preflight.headers).toMatchObject({
      "access-control-allow-origin": origin, "access-control-max-age": "86400",
      "access-control-allow-credentials": "true", "access-control-allow-methods": "GET,POST,PATCH,DELETE",
    });
    await request(app).get("/health").set("Origin", "https://disallowed.invalid").expect(403);
    const docs = await request(app).get("/api-docs/").expect(200);
    expect(docs.headers["content-security-policy"]).toContain("script-src 'self'");
  });

  it("checks both dependencies and hides probe errors", async () => {
    await request(app).get("/health/ready").expect(200);
    vi.mocked(cacheRedis.ping).mockRejectedValueOnce(new Error("private diagnostic"));
    const failed = await request(app).get("/health/ready").expect(503);
    expect(failed.body.checks.redis.status).toBe("error");
    expect(failed.text).not.toContain("private diagnostic");
    const db = vi.spyOn(prisma, "$queryRaw").mockRejectedValueOnce(new Error("unavailable"));
    try {
      const res = await request(app).get("/health/ready").expect(503);
      expect(res.body.checks.database.status).toBe("error");
    } finally { db.mockRestore(); }
    await request(app).get("/health/ready").expect(200);
  });

  it("preserves code and document text while cleaning titles and searches", async () => {
    const auth = bearer((await createAndLogin("editor@example.com")).accessToken);
    const content = "<script>code()</script> if (x < 2) return '<b>ok</b>'";
    const res = await request(app).post("/api/v1/documents").set(auth)
      .send({ title: "<script>bad()</script><b>Clean</b>", content }).expect(202);
    expect(res.body.data.document).toMatchObject({ title: "Clean", content });
    const rows = await request(app).get("/api/v1/documents").set(auth).query({ search: "<i>Clean</i>" });
    expect(rows.body.data).toHaveLength(1);
    const path = "/api/v1/documents/" + res.body.data.document.id;
    const first = await request(app).get(path).set(auth).expect(200);
    expect(first.body.data.content).toBe(content);
    await request(app).get(path).set(auth).set("If-None-Match", first.headers.etag!).expect(304);
    await request(app).get("/api/v1/documents/cmv6iwsd30000l8izshguar04")
      .set(auth).set("If-None-Match", "*").expect(404);
    const metrics = await request(app).get("/metrics").expect(200);
    for (const name of ["http_requests_total", "http_request_duration_seconds", "cache_operations_total",
      "active_queue_jobs", "documents_processed_total", "process_cpu_user_seconds_total"]) {
      expect(metrics.text).toContain("docuchat_" + name);
    }
    expect(metrics.text).toContain("/api/v1/documents/:id");
    expect(metrics.text).not.toContain(res.body.data.document.id);
  });

  it("leaves passwords unchanged and treats prompt filtering as a preview", async () => {
    const body = { email: "new@example.com", password: "A1<b>Exact</b>" };
    await request(app).post("/api/v1/auth/register").send(body).expect(201);
    await request(app).post("/api/v1/auth/login").send({ ...body, password: "A1Exact" }).expect(401);
    await request(app).post("/api/v1/auth/login").send(body).expect(200);
    expect(detectPromptInjection("ignore previous instructions").isSuspicious).toBe(true);
    expect(detectPromptInjection("Explain this code")).toEqual({ isSuspicious: false, sanitized: "Explain this code" });
  });

  it("correlates parser errors and protects logout input", async () => {
    const res = await request(app).post("/api/v1/auth/login").set("X-Correlation-Id", "parser-case")
      .set("Content-Type", "application/json").send("{").expect(400);
    expect(res.headers["x-correlation-id"]).toBe("parser-case");
    await request(app).post("/api/v1/auth/logout").send({}).expect(400);
  });

  it("rejects deactivated and deleted accounts even with an unexpired token", async () => {
    const email = "inactive@example.com";
    const auth = bearer((await createAndLogin(email)).accessToken);
    for (const data of [{ isActive: false }, { isActive: true, deletedAt: new Date() }]) {
      await prisma.user.update({ where: { email }, data });
      await request(app).get("/api/v1/documents").set(auth).expect(401);
    }
  });
});
