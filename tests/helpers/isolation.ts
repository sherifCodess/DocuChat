import { assertDisposablePostgres } from "../../src/lib/testDestination";

export function assertTestDatabase(url = process.env.DATABASE_URL) {
  assertDisposablePostgres(url);
}

export function assertTestRedis(host: string, port: string) {
  if (host !== "127.0.0.1" || port !== "16379") {
    throw new Error("Tests require the isolated loopback Redis port 16379");
  }
}
