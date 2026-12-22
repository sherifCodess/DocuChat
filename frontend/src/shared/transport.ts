import { Failure, failure, record } from "./errors";
export function publicOrigin(value: string) {
  const url = new URL(value);
  if (
    url.origin !== value ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      ))
  )
    throw new Failure("Invalid public API origin.");
  return value;
}
export type Options = {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  demo?: boolean;
  key?: string;
  progress?: (percent: number) => void;
  etag?: string;
};
function upload(
  url: string,
  headers: Headers,
  body: FormData,
  signal: AbortSignal,
  progress: Options["progress"],
) {
  return new Promise<Response>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    headers.forEach((v, k) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total)
        progress?.(Math.floor((100 * e.loaded) / e.total));
    };
    const cancel = () => xhr.abort();
    signal.addEventListener("abort", cancel, { once: true });
    xhr.onloadend = () => signal.removeEventListener("abort", cancel);
    xhr.onerror = xhr.onabort = () => reject(new Error("Upload interrupted"));
    xhr.onload = () => {
      const responseHeaders = new Headers();
      for (const key of ["retry-after", "x-correlation-id"]) {
        const value = xhr.getResponseHeader(key);
        if (value) responseHeaders.set(key, value);
      }
      resolve(
        new Response(xhr.responseText, {
          status: xhr.status,
          headers: responseHeaders,
        }),
      );
    };
    xhr.send(body);
  });
}
export async function request(
  path: string,
  opts: Options = {},
  token?: string,
) {
  const url =
    publicOrigin(import.meta.env.VITE_API_ORIGIN || "http://localhost:3000") +
    "/api/v1" +
    path;
  const headers = new Headers();
  if (token) headers.set("Authorization", "Bearer " + token);
  if (opts.demo) headers.set("X-DocuChat-Demo", "synthetic");
  if (opts.key) headers.set("Idempotency-Key", opts.key);
  if (opts.etag) headers.set("If-None-Match", opts.etag);
  const method = opts.method ?? "GET";
  const deadline = AbortSignal.timeout(method === "GET" ? 20000 : 120000);
  const signal = opts.signal
    ? AbortSignal.any([opts.signal, deadline])
    : deadline;
  const start = performance.now();
  let status = 0;
  let ref: string | undefined;
  try {
    signal.throwIfAborted();
    const body = opts.body;
    if (body !== undefined && !(body instanceof FormData))
      headers.set("Content-Type", "application/json");
    const response =
      body instanceof FormData
        ? await upload(url, headers, body, signal, opts.progress)
        : await fetch(url, {
            signal,
            method,
            headers,
            body: JSON.stringify(body),
            cache: "no-store",
            credentials: "omit",
            redirect: "error",
          });
    status = response.status;
    const raw: unknown =
      status === 304 ? null : await response.json().catch(() => null);
    signal.throwIfAborted();
    if (!response.ok && status !== 304) {
      const problem = failure(status, raw, response.headers, method !== "GET");
      ref = problem.ref;
      throw problem;
    }
    return { raw, status, etag: response.headers.get("etag") ?? undefined };
  } catch (e) {
    if (e instanceof Failure) throw e;
    if (opts.signal?.aborted) throw opts.signal.reason;
    throw new Failure(
      (deadline.aborted ? "Request timed out." : "Network interrupted.") +
        (method === "GET"
          ? " Check your connection."
          : " Outcome unknown. Check before repeating."),
    );
  } finally {
    record({
      kind: "request",
      ms: Math.round(performance.now() - start),
      status,
      ref,
    });
  }
}
