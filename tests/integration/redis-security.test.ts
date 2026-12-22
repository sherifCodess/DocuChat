import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import request from "supertest";
import express from "express";
import app from "../../src/app";
import { cacheRedis } from "../../src/cache/connection";
import { cacheDelPatternStrict, cacheGetOrSet } from "../../src/cache/cache";
import { keyPrefix } from "../../src/lib/namespace";
import { prisma } from "../../src/lib/prisma";
import { logger } from "../../src/lib/logger";
import { appEvents } from "../../src/lib/events";
import { AUTH_EVENTS } from "../../src/events/auth.events";
import { getUserPermissions } from "../../src/services/user.service";
import { apiLimiter, chatLimiter, uploadLimiter } from "../../src/middleware/rateLimit";
import { SlidingWindowStore } from "../../src/middleware/slidingWindowStore";
import { trackSuspiciousActivity } from "../../src/middleware/suspiciousActivity";
import { createAndLogin, bearer } from "../helpers/auth";
import { resetDatabase } from "../helpers/setup";

vi.unmock("../../src/cache/connection");

beforeAll(async () => {
  if (!keyPrefix.startsWith("docuchat:test:")) throw new Error("Unsafe Redis test namespace");
  await vi.waitFor(async () => expect(await cacheRedis.ping()).toBe("PONG"), { timeout: 4000 });
  await resetDatabase();
});
afterAll(async () => {
  try {
    if (keyPrefix.startsWith("docuchat:test:")) await cacheDelPatternStrict("*");
  } finally { cacheRedis.disconnect(); }
});

const probe = express();
probe.use("/:tier/:id", (req, _res, next) => {
  req.user = { id: String(req.params.id), tier: String(req.params.tier), role: "member" };
  next();
}, apiLimiter);
probe.get("/:tier/:user", (_req, res) => res.sendStatus(200));
probe.post("/:tier/:user/upload", uploadLimiter, (_req, res) => res.sendStatus(202));
probe.post("/:tier/:user/chat", chatLimiter, (_req, res) => res.sendStatus(201));
probe.get("/:tier/:user/:id", trackSuspiciousActivity, (_req, res) => res.sendStatus(200));

describe("isolated Redis security", () => {
  it("enforces atomic sliding windows and reclaims expired entries without moving the others", async () => {
    const store = new SlidingWindowStore(keyPrefix + "window:", 60000);
    const results = await Promise.all(Array.from({ length: 20 }, () => store.increment("5|a")));
    expect(results.filter(hit => hit.totalHits <= 5)).toHaveLength(5);
    const key = keyPrefix + "window:a";
    expect(await cacheRedis.zcard(key)).toBe(5);
    const [first] = await cacheRedis.zrange(key, "0", "0");
    await cacheRedis.zadd(key, "1", first);
    expect((await store.increment("5|a")).totalHits).toBe(5);
    expect((await store.increment("5|a")).totalHits).toBe(6);
    expect(await cacheRedis.pttl(key)).toBeGreaterThan(0);
  });

  it.each([["free", 100, 5, 10], ["pro", 500, 50, 30], ["enterprise", 2000, 500, 100]] as const)(
    "enforces %s tier and stacks general limits", async (tier, general, upload, chat) => {
      const path = "/" + tier + "/" + tier;
      const first = await request(probe).get(path).expect(200);
      expect(first.headers["ratelimit-limit"]).toBe(String(general));
      const uploadRes = await request(probe).post(path + "/upload").expect(202);
      expect(uploadRes.headers["ratelimit-limit"]).toBe(String(upload));
      expect(Number(uploadRes.headers["ratelimit-reset"])).toBeGreaterThan(0);
      const chatRes = await request(probe).post(path + "/chat").expect(201);
      expect(chatRes.headers["ratelimit-limit"]).toBe(String(chat));
      const last = await request(probe).get(path).expect(200);
      expect(last.headers["ratelimit-remaining"]).toBe(String(general - 4));
      if (tier !== "enterprise") {
        for (let i = 1; i < upload; i++) await request(probe).post(path + "/upload").expect(202);
        const exceeded = await request(probe).post(path + "/upload").expect(429);
        expect(Number(exceeded.headers["retry-after"])).toBeGreaterThan(0);
      }
    }, 20000);

  it("deduplicates login and rolling document alerts at the exact thresholds", async () => {
    const warn = vi.spyOn(logger, "warn");
    try {
      const login = "Repeated failed login attempts from one IP";
      for (let i = 0; i < 6; i++) appEvents.emit(AUTH_EVENTS.LOGIN_FAILED, { ip: "192.0.2.9" });
      await vi.waitFor(() => expect(warn.mock.calls.filter(([m]) => String(m) === login)).toHaveLength(1));
      const alert = "Suspicious document access volume detected";
      const hit = (i: number) => request(probe).get("/free/observer/doc-" + i).expect(200);
      for (let i = 1; i < 50; i++) await hit(i);
      await hit(1);
      const key = keyPrefix + "security:document-access:observer";
      expect(await cacheRedis.zcard(key)).toBe(49);
      expect(warn.mock.calls.filter(([m]) => String(m) === alert)).toHaveLength(0);
      await hit(50);
      await hit(51);
      await vi.waitFor(() => expect(warn.mock.calls.filter(([m]) => String(m) === alert)).toHaveLength(1));
      expect(warn).toHaveBeenCalledWith(alert, expect.objectContaining({ uniqueDocuments: 50 }));
    } finally { warn.mockRestore(); }
  }, 15000);

  it("coalesces concurrent cache reads and guards revoked grants during stale cache refills", async () => {
    const load = vi.fn(async () => "value");
    await Promise.all(Array.from({ length: 8 }, () => cacheGetOrSet("burst", 60, load)));
    expect(load).toHaveBeenCalledOnce();
    const admin = await createAndLogin("admin-cache@example.com", "admin");
    const member = await createAndLogin("member-cache@example.com");
    const { id } = await prisma.user.findUniqueOrThrow({ where: { email: "member-cache@example.com" } });
    const roleUrl = "/api/v1/admin/users/" + id + "/roles";
    const hasAdmin = async () => (await getUserPermissions(id)).has("roles:manage");
    expect(await hasAdmin()).toBe(false);
    await request(app).post(roleUrl).set(bearer(admin.accessToken)).send({ roleName: "admin" }).expect(200);
    expect(await hasAdmin()).toBe(true);
    const key = keyPrefix + "permissions:" + id;
    const old = await cacheRedis.get(key);
    expect(old).toBeTruthy();
    expect(await cacheRedis.ttl(key)).toBeGreaterThan(290);
    await cacheRedis.set(key, JSON.stringify({ ...JSON.parse(old!),
      permissions: [...JSON.parse(old!).permissions, "bogus:grant"] }), "EX", 300);
    expect((await getUserPermissions(id)).has("bogus:grant")).toBe(false);
    await request(app).delete(roleUrl + "/admin").set(bearer(admin.accessToken)).expect(200);
    expect(await cacheRedis.exists(key)).toBe(0);
    await cacheRedis.set(key, old!, "EX", 300);
    expect(await hasAdmin()).toBe(false);
    await request(app).get("/api/v1/admin/roles").set(bearer(member.accessToken)).expect(403);
    const doc = await prisma.document.create({ data: { userId: id, title: "Cache", content: "Only in SQLite" } });
    const path = "/api/v1/documents/" + doc.id;
    for (let i = 0; i < 2; i++) await request(app).get(path).set(bearer(member.accessToken)).expect(200);
    const metadata = JSON.parse((await cacheRedis.get(keyPrefix + "doc:" + doc.id))!);
    expect(metadata.id).toBe(doc.id);
    expect(metadata).not.toHaveProperty("content");
    await request(app).delete(path).set(bearer(admin.accessToken)).expect(200);
    await request(app).get(path).set(bearer(member.accessToken)).expect(404);
  });

  it("blocks excess public auth attempts but keeps session termination available", async () => {
    const session = await createAndLogin("end@example.com");
    for (let i = 0; i < 10; i++) await request(app).post("/api/v1/auth/login").send({});
    const limited = await request(app).post("/api/v1/auth/register").send({}).expect(429);
    expect(limited.headers["ratelimit-limit"]).toBe("10");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    await request(app).post("/api/v1/auth/logout").send({ refreshToken: session.refreshToken }).expect(200);
    await request(app).post("/api/v1/auth/refresh").send({ refreshToken: session.refreshToken }).expect(401);
  });

  it("automatically reconnects after transport loss without resetting counters", async () => {
    const store = new SlidingWindowStore(keyPrefix + "reconnect:", 60000);
    await store.increment("3|probe");
    const ready = once(cacheRedis, "ready", { signal: AbortSignal.timeout(5000) });
    cacheRedis.disconnect(true);
    await ready;
    expect((await store.increment("3|probe")).totalHits).toBe(2);
    await request(app).get("/health/ready").expect(200);
  }, 8000);

  it("separates refresh and invalid logout budgets from a valid session", async () => {
    const session = await createAndLoginAfterReset();
    const refresh = () => request(app).post("/api/v1/auth/refresh").send({});
    await cacheDelPatternStrict("rl:refresh:*");
    for (let i = 0; i < 60; i++) await refresh().expect(400);
    await refresh().expect(429);
    const invalid = () => request(app).post("/api/v1/auth/logout").send({});
    for (let i = 0; i < 10; i++) await invalid().expect(400);
    await invalid().expect(429);
    await request(app).post("/api/v1/auth/logout").send({ refreshToken: session.refreshToken }).expect(200);
  }, 20000);

  it("fails closed during Redis disconnect and resumes after reconnect", async () => {
    const session = await createAndLoginAfterReset();
    cacheRedis.disconnect();
    await vi.waitFor(() => expect(cacheRedis.status).toBe("end"));
    try {
      await request(app).get("/health/ready").expect(503);
      const failed = await request(app).get("/api/v1/documents").set(bearer(session.accessToken)).expect(503);
      expect(failed.body.error.code).toBe("RATE_LIMITING_UNAVAILABLE");
      await request(app).post("/api/v1/auth/logout").send({ refreshToken: session.refreshToken }).expect(200);
    } finally { await cacheRedis.connect(); }
    await request(app).get("/health/ready").expect(200);
    await request(app).get("/api/v1/documents").set(bearer(session.accessToken)).expect(200);
    await cacheDelPatternStrict("rl:refresh:*");
    await request(app).post("/api/v1/auth/refresh").send({ refreshToken: session.refreshToken }).expect(401);
  });
});

async function createAndLoginAfterReset() {
  await cacheDelPatternStrict("rl:auth:*");
  return createAndLogin("outage-" + crypto.randomUUID() + "@example.com");
}
