import { createContext, useContext } from "react";
import { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { Failure, clearDiagnostics } from "./errors";
import { request, type Options } from "./transport";
const pair = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
});
const user = z.object({ id: z.string(), email: z.string(), tier: z.string() });
const login = pair.extend({ user });
export const id = z.union([z.cuid(), z.uuid()]);
export const segment = (key: string) => encodeURIComponent(id.parse(key));
export const result = <T,>(shape: z.ZodType<T>) =>
  z.object({ success: z.literal(true), data: shape }).transform((v) => v.data);
export const list = <T,>(shape: z.ZodType<T>) =>
  z.object({
    success: z.literal(true),
    data: z.array(shape),
    meta: z.object({ page: z.number(), limit: z.number(), total: z.number() }),
  });
export const deleted = result(z.object({ id: z.string() }));
export async function register(email: string, password: string) {
  return result(user).parse(
    (
      await request("/auth/register", {
        method: "POST",
        body: { email, password },
      })
    ).raw,
  );
}
export async function signIn(
  email: string,
  password: string,
  expired: () => void,
) {
  const data = login.parse(
    (
      await request("/auth/login", {
        method: "POST",
        body: { email, password },
      })
    ).raw,
  );
  return new Session(data, expired);
}
export class Session {
  readonly client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 20000,
        gcTime: 120000,
        refetchOnWindowFocus: false,
        networkMode: "always",
      },
      mutations: { retry: false, gcTime: 0, networkMode: "always" },
    },
  });
  readonly user: z.infer<typeof user>;
  private tokens: z.infer<typeof pair>;
  private refreshing?: Promise<void>;
  private lifetime = new AbortController();
  private cooldown = new Map<string, number>();
  constructor(
    data: z.infer<typeof login>,
    private expired: () => void,
  ) {
    this.tokens = pair.parse(data);
    this.user = data.user;
  }
  private rotate() {
    this.refreshing ??= request("/auth/refresh", {
      method: "POST",
      body: { refreshToken: this.tokens.refreshToken },
    })
      .then((res) => {
        this.tokens = pair.parse(res.raw);
      })
      .catch(() => {
        if (!this.lifetime.signal.aborted) {
          this.clear();
          this.expired();
        }
        throw new Failure("Session expired. Sign in again.", 401);
      })
      .finally(() => {
        this.refreshing = undefined;
      });
    return this.refreshing;
  }
  private clear() {
    this.lifetime.abort();
    this.client.clear();
    clearDiagnostics();
    this.cooldown.clear();
  }
  async logout() {
    this.clear();
    await this.refreshing;
    await request("/auth/logout", {
      method: "POST",
      body: { refreshToken: this.tokens.refreshToken },
    });
  }
  async call<T>(
    path: string,
    shape: z.ZodType<T>,
    options: Options = {},
    previous?: { etag?: string; data: T },
  ) {
    const signal = AbortSignal.any([
      this.lifetime.signal,
      ...(options.signal ? [options.signal] : []),
    ]);
    signal.throwIfAborted();
    const bucket = (options.method ?? "GET") + path.split("?")[0];
    for (const [path, time] of this.cooldown)
      if (time <= Date.now()) this.cooldown.delete(path);
    const until = this.cooldown.get(bucket) ?? 0;
    if (until > Date.now())
      throw new Failure(
        "Please wait before repeating this request.",
        429,
        until,
      );
    await this.refreshing;
    signal.throwIfAborted();
    for (let i = 0; i < 2; i++) {
      const token = this.tokens.accessToken;
      try {
        const res = await request(
          path,
          { ...options, signal, etag: previous?.etag },
          token,
        );
        signal.throwIfAborted();
        if (res.status === 304 && previous) return previous;
        return { data: shape.parse(res.raw), etag: res.etag };
      } catch (e) {
        signal.throwIfAborted();
        if (
          e instanceof Failure &&
          e.status === 403 &&
          path !== "/auth/permissions"
        )
          void this.client.invalidateQueries({ queryKey: ["permissions"] });
        if (e instanceof Failure && e.retryAt)
          this.cooldown.set(bucket, e.retryAt);
        if (!(e instanceof Failure) || e.status !== 401 || signal.aborted)
          throw e;
        if (i === 1) {
          this.clear();
          this.expired();
          throw e;
        }
        // Authentication runs before every protected handler. A rejected write is never replayed.
        if (token === this.tokens.accessToken) await this.rotate();
        signal.throwIfAborted();
        if (options.method && options.method !== "GET")
          throw new Failure("Session renewed. Submit again to continue.", 401);
      }
    }
    throw new Failure("Session expired.");
  }
  async read<T>(path: string, shape: z.ZodType<T>, signal: AbortSignal) {
    return (await this.call(path, shape, { signal })).data;
  }
  async write<T>(
    path: string,
    shape: z.ZodType<T>,
    body?: unknown,
    options: Options = {},
  ) {
    return (await this.call(path, shape, { method: "POST", body, ...options }))
      .data;
  }
}
export const SessionContext = createContext<Session | null>(null);
export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("Sign in required");
  return session;
}
