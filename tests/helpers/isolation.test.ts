import { describe, it, expect } from "vitest";
import { assertTestDatabase, assertTestRedis } from "./isolation";

describe("test isolation", () => {
  it.each(["file:./dev.db", "file:./test-data/dev.db", "file:./test.db?mode=rw", "file:../test.db", ""])("refuses %s", url => {
    expect(() => assertTestDatabase(url)).toThrow();
  });
  it("rejects altered PostgreSQL destinations and connection options", () => {
    const url = process.env.DATABASE_URL!;
    for (const bad of [url.replace("15432","5432"), url.replace("127.0.0.1","localhost"),
      url + "?schema=public", url.replace("/docuchat_test", "/production")]) {
      expect(() => assertTestDatabase(bad)).toThrow();
    }
  });
  it("refuses shared Redis and non-local Redis", () => {
    expect(() => assertTestRedis("127.0.0.1", "6379")).toThrow();
    expect(() => assertTestRedis("localhost", "16379")).toThrow();
    expect(() => assertTestRedis("127.0.0.1", "16379")).not.toThrow();
  });
});
