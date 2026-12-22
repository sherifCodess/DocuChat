import { afterEach, describe, it, expect, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { z } from "zod";
import { Session } from "../src/shared/session";
import { Failure, describe as explain, failure } from "../src/shared/errors";
import { publicOrigin } from "../src/shared/transport";
import Answer, { safeLink } from "../src/shared/markdown";
import { nextPoll } from "../src/shared/ui";
import { Auth } from "../src/features/auth";
import { fileError, excerpt } from "../src/features/documents/api";
import { source } from "../src/shared/evidence";
const initial = {
  accessToken: "old",
  refreshToken: "r1",
  user: { email: "demo@example.invalid", id: "user", tier: "free" },
};
function session(end = vi.fn()) {
  return new Session(initial, end);
}
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status });
const pair = { accessToken: "new", refreshToken: "r2" };
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("sessions", () => {
  it("rotates one pair for concurrent 401s and logs out using the replacement", async () => {
    const s = session(),
      refresh = vi.fn(),
      revoke = vi.fn();
    vi.stubGlobal("fetch", async (url: string, o: RequestInit) => {
      if (url.endsWith("/refresh")) {
        refresh(o.body);
        return json(pair);
      }
      if (url.endsWith("/logout")) {
        revoke(o.body);
        return json({});
      }
      return new Headers(o.headers).get("Authorization") === "Bearer new"
        ? json("ok")
        : json({}, 401);
    });
    expect(
      await Promise.all(
        Array.from({ length: 8 }, () =>
          s.read("/memory", z.string(), new AbortController().signal),
        ),
      ),
    ).toEqual(Array(8).fill("ok"));
    expect(refresh).toHaveBeenCalledTimes(1);
    await s.logout();
    expect(revoke).toHaveBeenCalledWith(JSON.stringify({ refreshToken: "r2" }));
  });
  it("never resubmits writes after authentication failure", async () => {
    const s = session(),
      mock = vi
        .fn()
        .mockResolvedValueOnce(json({}, 401))
        .mockResolvedValueOnce(json(pair));
    vi.stubGlobal("fetch", mock);
    await expect(s.write("/documents", z.string(), {})).rejects.toMatchObject({
      status: 401,
    });
    expect(mock).toHaveBeenCalledTimes(2);
  });
  it("expires on unsuccessful refresh and erases private data", async () => {
    const end = vi.fn(),
      s = session(end);
    s.client.setQueryData(["memory"], "secret");
    vi.stubGlobal("fetch", async () => json({}, 401));
    await expect(s.call("/memory", z.string())).rejects.toBeInstanceOf(Failure);
    expect(end).toHaveBeenCalledOnce();
    expect(s.client.getQueryData(["memory"])).toBeUndefined();
  });
  it("rejects old responses after account changes and does not retain the cache if logout fails", async () => {
    const a = session(),
      b = session(),
      wait = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockReturnValueOnce(wait.promise)
        .mockRejectedValueOnce(new Error()),
    );
    a.client.setQueryData(["docs"], 42);
    const read = a.call("/documents", z.string());
    await Promise.resolve();
    await expect(a.logout()).rejects.toThrow();
    wait.resolve(json("stale"));
    await expect(read).rejects.toThrow();
    for (const s of [a, b])
      expect(s.client.getQueryData(["docs"])).toBeUndefined();
  });
  it("deduplicates active queries and respects conditional GET", async () => {
    const s = session(),
      fetcher = vi.fn(async () => new Response(null, { status: 304 }));
    vi.stubGlobal("fetch", fetcher);
    const query = {
      queryKey: ["detail"],
      queryFn: () =>
        s.call("/documents/a", z.string(), {}, { data: "match", etag: "etag" }),
    };
    const results = await Promise.all([
      s.client.fetchQuery(query),
      s.client.fetchQuery(query),
    ]);
    expect(results[1].data).toBe("match");
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("honors retry metadata without leaking server messages", async () => {
    const s = session(),
      mock = vi.fn(async () =>
        json(
          {
            error: {
              code: "AI_QUOTA",
              message: "internal path",
              details: { retryAfter: 60 },
            },
          },
          429,
        ),
      );
    vi.stubGlobal("fetch", mock);
    for (let i = 0; i < 2; i++)
      await expect(
        s.write("/agent/research", z.string()),
      ).rejects.toMatchObject({ status: 429 });
    expect(mock).toHaveBeenCalledTimes(1);
    const msg = explain(
      failure(
        503,
        { error: { code: "QUEUE_UNAVAILABLE", message: "private" } },
        new Headers({ "retry-after": "20" }),
      ),
    );
    expect(msg).toContain("Document saved");
    expect(msg).not.toContain("private");
    expect(msg).toContain("Try after");
  });
});
describe("browser boundaries", () => {
  it("restricts the public origin", () => {
    expect(publicOrigin("https://api.example.com")).toContain("https");
    for (const raw of [
      "http://example.com",
      "https://a.com/api",
      "https://name@example.com",
    ])
      expect(() => publicOrigin(raw)).toThrow();
  });
  it("renders GFM and blocks active HTML, embedded images and unsafe links", () => {
    const { container } = render(
      <Answer
        content={
          "# Findings\n\n[a](javascript:alert) <script>alert(1)</script> ![image](https://tracker.invalid) [b](https://example.org)\n\n|Fact|\n|---|\n|17|"
        }
      />,
    );
    expect(container.querySelectorAll("script,img,iframe")).toHaveLength(0);
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link").getAttribute("rel")).toContain("noopener");
    expect(screen.getByRole("table")).toBeTruthy();
    for (const link of [
      "data:text/html,hello",
      "//example.com",
      "javascript:x",
      "https://a@b",
    ])
      expect(safeLink(link)).toBeUndefined();
  });
  it("validates a synthetic registration and returns to login", async () => {
    const fetcher = vi.fn(async () =>
      json({ success: true, data: initial.user }, 201),
    );
    vi.stubGlobal("fetch", fetcher);
    render(<Auth message="" expired={vi.fn()} onLogin={vi.fn()} />);
    fireEvent.click(screen.getByText("Create account"));
    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: initial.user.email },
    });
    const password = screen.getByLabelText("Password", {
      exact: false,
      selector: "input",
    });
    fireEvent.change(password, { target: { value: "weak" } });
    expect((password as HTMLInputElement).checkValidity()).toBe(false);
    fireEvent.change(password, { target: { value: "Synthetic1" } });
    fireEvent.click(screen.getByText("Create account"));
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("checks file types, byte limits and delayed polling bounds", () => {
    expect(
      fileError(new File(["ok"], "a.md", { type: "text/plain" })),
    ).toBeUndefined();
    expect(
      fileError(new File(["ok"], "a.pdf", { type: "text/plain" })),
    ).toBeTruthy();
    expect(
      fileError(new File([new Uint8Array(15000001)], "a.txt")),
    ).toBeTruthy();
    expect(nextPoll(8)).toBe(false);
    expect(nextPoll(3)).toBe(6000);
    expect(
      nextPoll(1, new Date(Date.now() + 60000).toISOString()),
    ).toBeGreaterThan(59000);
  });
  it("validates revisions and UTF-16 offsets", () => {
    const c = source.parse({
      documentId: crypto.randomUUID(),
      chunkId: "a",
      documentTitle: "test",
      index: 1,
      score: 1,
      chunkIndex: 0,
      revision: 1,
      tokenCount: 1,
      page: null,
      startChar: 2,
      endChar: 4,
    });
    expect(excerpt("🪐17", 1, c)).toBe("17");
    expect(excerpt("🪐17", 2, c)).toBeNull();
  });
});

it("authenticates in memory, toggles password visibility and recovers from invalid credentials", async () => {
  const onLogin = vi.fn(),
    expired = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json(initial)),
  );
  render(<Auth message="" expired={expired} onLogin={onLogin} />);
  fireEvent.change(screen.getByLabelText("Email address"), {
    target: { value: initial.user.email },
  });
  const field = document.querySelector(
    "input[name=password]",
  ) as HTMLInputElement;
  fireEvent.change(field, { target: { value: "Synthetic1" } });
  fireEvent.click(screen.getByLabelText("Show password"));
  expect(field.type).toBe("text");
  fireEvent.click(screen.getByLabelText("Hide password"));
  fireEvent.click(screen.getByText("Sign in"));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByText("Sign in"));
  await waitFor(() =>
    expect(onLogin).toHaveBeenCalledWith(expect.any(Session)),
  );
  expect(localStorage.length + sessionStorage.length).toBe(0);
});
it("sends multipart content with measured progress and safe retry metadata", async () => {
  const progress = vi.fn(),
    sent = vi.fn(),
    header = vi.fn();
  class Xhr {
    upload = { onprogress: vi.fn() };
    open = vi.fn();
    setRequestHeader = header;
    getResponseHeader = (key: string) => (key === "retry-after" ? "5" : null);
    status = 429;
    responseText = "{}";
    onload = vi.fn();
    onloadend = vi.fn();
    send(body: FormData) {
      sent(body);
      this.upload.onprogress({ lengthComputable: true, total: 4, loaded: 2 });
      this.onload();
      this.onloadend();
    }
  }
  vi.stubGlobal("XMLHttpRequest", Xhr);
  const form = new FormData();
  form.append("file", new File(["demo"], "sample.txt"));
  await expect(
    session().write("/documents/upload", z.unknown(), form, {
      progress,
      demo: true,
      key: "sample",
    }),
  ).rejects.toMatchObject({ status: 429 });
  expect(progress).toHaveBeenCalledWith(50);
  expect(sent).toHaveBeenCalledWith(form);
  expect(header).toHaveBeenCalledWith("idempotency-key", "sample");
});
it("keeps an interrupted multipart submission uncertain and never replays it", async () => {
  const started = Promise.withResolvers<void>(),
    send = vi.fn(),
    abort = vi.fn();
  class Xhr {
    upload = {};
    open = vi.fn();
    setRequestHeader = vi.fn();
    onabort = vi.fn();
    onloadend = vi.fn();
    send() {
      send();
      started.resolve();
    }
    abort() {
      abort();
      this.onabort();
      this.onloadend();
    }
  }
  const controller = new AbortController();
  vi.stubGlobal("XMLHttpRequest", Xhr);
  const action = session().write(
    "/documents/upload",
    z.unknown(),
    new FormData(),
    { signal: controller.signal },
  );
  await started.promise;
  controller.abort();
  await expect(action).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
  expect(abort).toHaveBeenCalledOnce();
});
it.each([true, false])(
  "reports clipboard permission outcome %s",
  async (permitted) => {
    const writeText = permitted
      ? vi.fn().mockResolvedValue(undefined)
      : vi.fn().mockRejectedValue(Error());
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(
      <Answer content={"[Label](https://example.org)\n\n```\nhello\n```"} />,
    );
    fireEvent.click(screen.getByText("Copy"));
    await screen.findByText(permitted ? "Copied" : "Select text to copy");
    expect(writeText).toHaveBeenCalledOnce();
  },
);
