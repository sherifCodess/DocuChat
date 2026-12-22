import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import request from "supertest";
import app from "../../src/app";
import { resetDatabase } from "../helpers/setup";
import { createAndLogin, bearer } from "../helpers/auth";

let productionApp: any;
let admin: string;
let member: string;

beforeAll(async () => {
  await resetDatabase();
  admin = (await createAndLogin("admin@example.com", "admin")).accessToken;
  member = (await createAndLogin("member@example.com")).accessToken;

  // A second copy of the app, started as if NODE_ENV were production
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("BACKEND_URL", "https://api.example.test");
  vi.resetModules();
  productionApp = (await import("../../src/app.js")).default;
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("Bull Board access", () => {
  it("is open outside production (as the doc allows for development)", async () => {
    const res = await request(app).get("/admin/queues");
    expect(res.status).toBe(200);
  });

  it("accepts the configured API origin and rejects a spoofed Host", async () => {
    await request(productionApp).post("/api/v1/documents").set("Origin", "https://api.example.test").expect(401);
    await request(productionApp).post("/api/v1/documents")
      .set("Host", "other.example.test").set("Origin", "https://other.example.test").expect(403);
  });

  it("requires a token in production", async () => {
    const res = await request(productionApp).get("/admin/queues");
    expect(res.status).toBe(401);
  });

  it("requires the roles:manage permission in production", async () => {
    const res = await request(productionApp).get("/admin/queues").set(bearer(member));
    expect(res.status).toBe(403);
  });

  it("protects production metrics with the administrative permission", async () => {
    await request(productionApp).get("/metrics").expect(401);
    await request(productionApp).get("/metrics").set(bearer(member)).expect(403);
    await request(productionApp).get("/metrics").set(bearer(admin)).expect(200);
  });

  it("lets an admin in during production", async () => {
    const res = await request(productionApp).get("/admin/queues").set(bearer(admin));
    expect(res.status).toBe(200);
  });
});
