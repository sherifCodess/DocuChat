import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { createAndLogin } from "../helpers/auth";
import app from "../../src/app";
import { resetDatabase, createTestUser } from "../helpers/setup";

beforeEach(async () => {
  await resetDatabase();
  await createTestUser({ email: "user@example.com" });
});

describe("simultaneous logins", () => {
  it("permits only one refresh rotation for concurrent requests", async () => {
    const { refreshToken } = await createAndLogin("rotation@example.com");
    const results = await Promise.all([1, 2].map(() =>
      request(app).post("/api/v1/auth/refresh").send({ refreshToken })));
    expect(results.map(r => r.status).sort()).toEqual([200, 401]);
  });
  it("maps competing registrations to one success and one conflict", async () => {
    const results = await Promise.all([1, 2].map(() => request(app).post("/api/v1/auth/register")
      .send({ email: "race@example.com", password: "ExamplePass11" })));
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  });
  it("issues a distinct refresh token to each login of the same user", async () => {
    const logins = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post("/api/v1/auth/login")
          .send({ email: "user@example.com", password: "TestPassword1!" }),
      ),
    );
    expect(logins.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const tokens = logins.map((r) => r.body.refreshToken);
    expect(new Set(tokens).size).toBe(5);
  });
});
