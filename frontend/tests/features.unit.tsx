import Workspace from "../src/pages/Workspace";
import { Upload } from "../src/features/documents/Upload";
import { afterEach, it, expect, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import type { ReactNode } from "react";
import { Session, SessionContext } from "../src/shared/session";
import { Library } from "../src/features/documents";
import { History } from "../src/features/conversations/History";
import Chat from "../src/features/conversations";
import Research from "../src/features/research";
import Memory from "../src/features/memory";
import Admin from "../src/features/admin";
import Reviews from "../src/features/reviews";
import { Boundary } from "../src/shared/ui";
const key = crypto.randomUUID(),
  doc = {
    id: key,
    title: "Research notes",
    content: "Synthetic only",
    status: "ready",
    filename: "notes.txt",
    chunkCount: 1,
    revision: 2,
    createdAt: "2026-12-01",
    updatedAt: "2026-12-02",
  };
const props = {
  select: vi.fn(),
  start: vi.fn(),
  removed: vi.fn(),
  manage: false,
  upload: false,
  toggleUpload: vi.fn(),
};
function data(value: unknown, meta?: object) {
  return Response.json({ success: true, data: value, meta });
}
function mount(
  view: ReactNode,
  handler: (url: string, opts: RequestInit) => Response | Promise<Response>,
) {
  const session = new Session(
    {
      user: { id: key, email: "viewer@example.invalid", tier: "free" },
      accessToken: "test",
      refreshToken: "test",
    },
    vi.fn(),
  );
  const fetcher = vi.fn(async (url: string, opts: RequestInit) =>
    handler(url, opts),
  );
  vi.stubGlobal("fetch", fetcher);
  render(
    <MemoryRouter>
      <SessionContext.Provider value={session}>
        <QueryClientProvider client={session.client}>
          {view}
        </QueryClientProvider>
      </SessionContext.Provider>
    </MemoryRouter>,
  );
  return { session, fetcher };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("shows only review placeholder even for malformed public draft content", async () => {
  mount(
    <Chat
      thread={key}
      clear={vi.fn()}
      open={vi.fn()}
      add={vi.fn()}
      library={vi.fn()}
      created={vi.fn()}
    />,
    () =>
      data([
        {
          id: key,
          role: "assistant",
          metadata: { reviewStatus: "PENDING" },
          content: "hidden draft",
        },
      ]),
  );
  expect(await screen.findByText(/Awaiting human/)).toBeTruthy();
  expect(screen.queryByText("hidden draft")).toBeNull();
});
it("keeps a delayed document pending and stops automatic refresh on terminal status", async () => {
  let state = "pending";
  const { session, fetcher } = mount(
    <Library {...props} selection={doc} />,
    (url) =>
      url.endsWith("processing-status")
        ? data({
            status: state,
            indexed: state === "ready",
            progress: null,
            error: null,
            resumeAt:
              state === "pending"
                ? new Date(Date.now() + 3600000).toISOString()
                : undefined,
          })
        : data(doc),
  );
  expect(await screen.findByText(/Quota delayed/)).toBeTruthy();
  expect(screen.queryByText("Start document chat")).toBeNull();
  state = "ready";
  await session.client.invalidateQueries({ queryKey: ["status"] });
  expect(await screen.findByText("Start document chat")).toBeTruthy();
  expect(screen.queryByText("Delete document")).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it("respects document pagination and sort criteria", async () => {
  const { fetcher } = mount(<Library {...props} />, (url) =>
    data([doc], {
      page: Number(new URL(url).searchParams.get("page")),
      limit: 10,
      total: 22,
    }),
  );
  fireEvent.click(await screen.findByLabelText("Next page"));
  expect(await screen.findByText("2 / 3")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Sort by"), {
    target: { value: "title" },
  });
  await waitFor(() =>
    expect(fetcher.mock.calls.at(-1)?.[0]).toContain("page=1&sortBy=title"),
  );
});
it("displays history empty state and handles access denial", async () => {
  mount(
    <>
      <History choose={vi.fn()} />
      <Admin />
    </>,
    (url) =>
      url.includes("/admin/")
        ? Response.json({}, { status: 403 })
        : data([], { page: 1, limit: 12, total: 0 }),
  );
  expect(await screen.findByText("Your chats will appear here.")).toBeTruthy();
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("Review change")).toBeNull();
});
it("does not expose the queue if reviewer access is denied", async () => {
  mount(<Reviews />, () => Response.json({}, { status: 403 }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("Claim next")).toBeNull();
});
it("prevents duplicate research, sends the attestation, and reports quota delays", async () => {
  const waiting = Promise.withResolvers<Response>();
  const { fetcher } = mount(<Research />, () => waiting.promise);
  fireEvent.change(screen.getByLabelText("Research question"), {
    target: { value: "Prism?" },
  });
  const form = screen.getByText("Run research").closest("form")!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  expect(
    new Headers(fetcher.mock.calls[0][1].headers).get("X-DocuChat-Demo"),
  ).toBe("synthetic");
  waiting.resolve(
    Response.json(
      { error: { code: "AI_QUOTA", details: { retryAfter: 60 } } },
      { status: 429 },
    ),
  );
  expect(await screen.findByText(/AI quota reached/)).toBeTruthy();
  expect(screen.getByDisplayValue("Prism?")).toBeTruthy();
});
it("confines a feature rendering failure while another feature loads", async () => {
  function Broken(): never {
    throw Error("broken");
  }
  vi.spyOn(console, "error").mockImplementation(() => {});
  mount(
    <>
      <Boundary>
        <Broken />
      </Boundary>
      <Memory />
    </>,
    () => data([]),
  );
  expect(await screen.findByText("No saved memories yet.")).toBeTruthy();
  expect(screen.getByText("Try again")).toBeTruthy();
});

const page = { page: 1, limit: 12, total: 1 };
const change = (el: HTMLElement, value: string) =>
  fireEvent.change(el, { target: { value } });
const clickText = (name: string) => fireEvent.click(screen.getByText(name));
function dialogs() {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
    close(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
}
function media(wide = true) {
  vi.stubGlobal("matchMedia", () => ({
    matches: wide,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  dialogs();
}
const all = [
  "roles:manage",
  "conversations:read",
  "conversations:create",
  "documents:read",
  "documents:create",
  "documents:delete",
  "users:manage",
];
const grant = { permissions: all, reviewer: true, aiAccess: "enabled" };
const row = {
  id: key,
  title: "Bound question",
  messageCount: 1,
  documentId: key,
  documentTitle: doc.title,
};
const message = {
  id: crypto.randomUUID(),
  content: "Synthetic question",
  role: "user",
};
const answer = {
  ...message,
  id: crypto.randomUUID(),
  role: "assistant",
  content: "Grounded reply",
  metadata: { reviewStatus: "APPROVED" },
};
const source = {
  index: 1,
  chunkIndex: 0,
  documentTitle: doc.title,
  documentId: key,
  chunkId: "example",
  revision: 2,
  score: 0.95,
  tokenCount: 3,
  page: 1,
  startChar: 0,
  endChar: 9,
};
const state = {
  status: "ready",
  indexed: true,
  progress: 100,
  resumeAt: null,
  error: null,
};
const chat = {
  clear: vi.fn(),
  add: vi.fn(),
  open: vi.fn(),
  library: vi.fn(),
  created: vi.fn(),
};
function workspace(url: string) {
  if (url.endsWith("/auth/permissions")) return data(grant);
  if (url.includes("/conversations?")) return data([row], page);
  if (url.endsWith("/messages"))
    return data([
      message,
      { ...answer, metadata: { ...answer.metadata, citations: [source] } },
    ]);
  if (url.includes("/documents?")) return data([doc], page);
  if (url.endsWith("/processing-status")) return data(state);
  if (url.endsWith("/" + key)) return data(doc);
  return data([]);
}
it("hides both research actions while keeping the composer available", async () => {
  media();
  mount(<Workspace logout={vi.fn()} />, (url) =>
    url.endsWith("/permissions")
      ? data({ ...grant, researchEnabled: false })
      : workspace(url),
  );
  const composer = await screen.findByLabelText("Message");
  expect((composer as HTMLTextAreaElement).disabled).toBe(false);
  expect(screen.queryAllByText("Research")).toHaveLength(0);
  expect(screen.getByText("Summarize")).toBeTruthy();
});
it("uses effective grants without probing, restores a bound thread, and removes revoked access", async () => {
  media();
  let revoked = false;
  const logout = vi.fn();
  const { session, fetcher } = mount(<Workspace logout={logout} />, (url) =>
    revoked && url.endsWith("/permissions")
      ? data({
          permissions: ["conversations:read"],
          reviewer: false,
          aiAccess: "restricted",
        })
      : workspace(url),
  );
  await screen.findByText("Bound question");
  expect(
    fetcher.mock.calls.some(
      ([url]) => url.includes("/admin/") || url.endsWith("/reviews"),
    ),
  ).toBe(false);
  expect(screen.getByText("Role management")).toBeTruthy();
  clickText("Dark mode");
  clickText("Light mode");
  fireEvent.click(screen.getByLabelText("Synthetic demo information"));
  expect(screen.getByText("Data and privacy")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Close"));
  clickText("Bound question");
  await screen.findByText("Grounded reply");
  expect(screen.getByTitle(doc.title)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Source 1/ }));
  expect(await screen.findByLabelText("Source passage")).toBeTruthy();
  expect(screen.getByText("Synthetic")).toBeTruthy();
  clickText("Start document chat");
  await screen.findByTitle("Clear document");
  fireEvent.click(screen.getByTitle("Clear document"));
  fireEvent.click(screen.getByLabelText("Toggle documents"));
  fireEvent.click(screen.getByLabelText("Toggle documents"));
  revoked = true;
  await session.client.invalidateQueries({ queryKey: ["permissions"] });
  await screen.findByText(/Live AI is limited/);
  expect(screen.queryByText("Research")).toBeNull();
  expect(screen.queryByText("Summarize")).toBeNull();
  expect(screen.queryByText("Role management")).toBeNull();
  expect(screen.queryByText("Reviews")).toBeNull();
  expect(screen.queryByText("Research notes")).toBeNull();
  expect(
    (screen.getByLabelText("Message") as HTMLTextAreaElement).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByLabelText("Sign out"));
  expect(logout).toHaveBeenCalledOnce();
}, 12000);
it("uses mobile drawers, nested upload, route transitions and revocation-safe navigation", async () => {
  media(false);
  mount(<Workspace logout={vi.fn()} />, workspace);
  await screen.findByText("Summarize");
  fireEvent.click(screen.getByLabelText("Toggle navigation"));
  clickText("Memory");
  expect(await screen.findByText("No saved memories yet.")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Toggle navigation"));
  clickText("New conversation");
  await screen.findByLabelText("Add a document");
  fireEvent.click(screen.getByLabelText("Add a document"));
  await screen.findByText("Choose a file or drop it here");
  expect(screen.getAllByRole("dialog")).toHaveLength(2);
  fireEvent(
    screen.getAllByRole("dialog")[1],
    new Event("cancel", { cancelable: true }),
  );
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  fireEvent.click(screen.getByLabelText("Close"));
  fireEvent.click(screen.getByLabelText("Toggle documents"));
  expect(await screen.findByText("Document library")).toBeTruthy();
}, 9000);
it("validates serialized UTF-8 bytes, text uploads and dropped types", async () => {
  dialogs();
  const saved = vi.fn();
  const { fetcher } = mount(<Upload saved={saved} close={vi.fn()} />, () =>
    data({ document: doc, jobId: "job" }),
  );
  const drop = screen.getByText("Choose a file or drop it here");
  fireEvent.dragOver(drop);
  fireEvent.drop(drop, {
    dataTransfer: { files: [new File(["test"], "bad.exe")] },
  });
  expect(screen.getByRole("alert").textContent).toContain("PDF");
  fireEvent.drop(drop, {
    dataTransfer: { files: [new File(["test"], "sample.md")] },
  });
  expect(screen.getByText("sample.md")).toBeTruthy();
  clickText("Paste text");
  change(screen.getByLabelText("Title"), "Sample");
  const content = screen.getByLabelText("Document text");
  change(content, "😀".repeat(26000));
  expect(screen.getByRole("alert").textContent).toContain("100 KiB");
  expect(
    (screen.getByText("Add to library") as HTMLButtonElement).disabled,
  ).toBe(true);
  change(content, "Synthetic text");
  fireEvent.click(screen.getByRole("checkbox"));
  clickText("Add to library");
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(fetcher.mock.calls).toHaveLength(1);
  expect(fetcher.mock.calls[0][1].body).toBe(
    JSON.stringify({ title: "Sample", content: "Synthetic text" }),
  );
});
it("limits initial text and restores earlier text without breaking a surrogate pair", async () => {
  dialogs();
  const removed = vi.fn();
  mount(
    <Library {...props} selection={doc} manage removed={removed} />,
    (url, opts) =>
      opts.method === "DELETE"
        ? data({ id: key })
        : url.endsWith("/processing-status")
          ? data(state)
          : data({ ...doc, content: "a".repeat(11999) + "😀tail" }),
  );
  await screen.findByText("Show more text");
  expect(screen.queryByText(/tail$/)).toBeNull();
  clickText("Show more text");
  expect(screen.getByText(/😀tail$/)).toBeTruthy();
  clickText("Delete document");
  clickText("Delete");
  await waitFor(() => expect(removed).toHaveBeenCalledWith(key));
});
it("submits search, status, reverse order and privileged document lookup", async () => {
  const select = vi.fn();
  const { fetcher } = mount(<Library {...props} lookup select={select} />, () =>
    data([doc], page),
  );
  await screen.findByText(doc.title);
  change(screen.getByLabelText("Search titles"), "Guide");
  fireEvent.click(screen.getByLabelText("Search"));
  change(screen.getByLabelText("Filter by status"), "ready");
  fireEvent.click(screen.getByLabelText(/reverse order/));
  await waitFor(() =>
    expect(fetcher.mock.calls.at(-1)?.[0]).toContain("status=ready"),
  );
  clickText("Open by document ID");
  change(screen.getByLabelText("Document ID"), "bad");
  clickText("Open document");
  expect(screen.getByRole("alert")).toBeTruthy();
  change(screen.getByLabelText("Document ID"), key);
  clickText("Open document");
  expect(select).toHaveBeenCalledWith(
    expect.objectContaining({ id: key, lookup: true }),
  );
});
it("renders a bounded history, keeping review decisions distinct from answers", async () => {
  mount(<Chat {...chat} thread={key} />, () =>
    data([
      ...Array.from({ length: 52 }, (_, i) => ({
        ...message,
        id: crypto.randomUUID(),
        content: "Note " + i,
      })),
      { ...answer, metadata: { reviewStatus: "REJECTED" } },
    ]),
  );
  await screen.findByText("Note 51");
  expect(screen.queryByText("Note 0")).toBeNull();
  fireEvent.click(screen.getByText(/Show earlier messages/));
  expect(screen.getByText("Note 0")).toBeTruthy();
  expect(screen.queryByText(answer.content)).toBeNull();
  expect(screen.getByText(/Answer rejected/)).toBeTruthy();
});
it("sends a question with one creation, without rebinding the subsequent write", async () => {
  const { fetcher } = mount(<Chat {...chat} doc={doc} />, (url, o) =>
    url.endsWith("/conversations")
      ? data({ id: key })
      : o.method === "POST"
        ? data({ userMessage: message, assistantMessage: answer })
        : data([]),
  );
  clickText("Summarize");
  clickText("Explain concepts");
  const field = screen.getByLabelText("Message");
  change(field, message.content);
  fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() =>
    expect(chat.created).toHaveBeenCalledWith(key, message.content),
  );
  const bodies = fetcher.mock.calls
    .filter(([, o]) => o.method === "POST")
    .map(([, o]) => JSON.parse(String(o.body)));
  expect(bodies).toEqual([
    { title: message.content, documentId: key },
    { content: message.content },
  ]);
});
it("waits for the first write before reading a new thread and hides held content", async () => {
  const held = {
    ...answer,
    content: "Private draft",
    metadata: { reviewStatus: "PENDING" },
  };
  const write = Promise.withResolvers<Response>();
  const reads = vi.fn(() => data([message, held]));
  const { fetcher } = mount(<Chat {...chat} doc={doc} />, (url, opts) => {
    if (url.endsWith("/conversations")) return data({ id: key });
    return opts.method === "POST" ? write.promise : reads();
  });
  const field = screen.getByLabelText("Message");
  change(field, message.content);
  fireEvent.keyDown(field, { key: "Enter" });
  await screen.findByText(doc.title, { selector: "span.context > span" });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(reads).not.toHaveBeenCalled();
  write.resolve(data({ userMessage: message, assistantMessage: held }));
  expect(await screen.findByText(/Awaiting human review/)).toBeTruthy();
  expect(screen.queryByText(held.content)).toBeNull();
  await waitFor(() => expect(reads).toHaveBeenCalledOnce());
});
it("shows the research outcome and source labels", async () => {
  mount(<Research />, () =>
    data({
      answer: "The station",
      sources: ["Guide"],
      confidence: "high",
      metadata: { terminationReason: "completed" },
    }),
  );
  change(screen.getByLabelText("Research question"), "Where is it?");
  clickText("Run research");
  expect(await screen.findByText("The station")).toBeTruthy();
  expect(screen.getByText(/Guide/)).toBeTruthy();
});
it("confirms and removes a memory", async () => {
  dialogs();
  let present = true;
  mount(<Memory />, (_, opts) => {
    if (opts.method === "DELETE") {
      present = false;
      return data({ id: key });
    }
    return data(
      present
        ? [
            {
              id: key,
              type: "FACT",
              content: "Synthetic",
              importance: 0.8,
              createdAt: doc.createdAt,
              expiresAt: null,
            },
          ]
        : [],
    );
  });
  await screen.findByText("Delete memory");
  clickText("Delete memory");
  clickText("Delete");
  expect(await screen.findByText("Memory deleted.")).toBeTruthy();
  expect(await screen.findByText("No saved memories yet.")).toBeTruthy();
});
it.each(["assign", "revoke"])(
  "confirms the %s role operation",
  async (action) => {
    dialogs();
    const { fetcher } = mount(<Admin />, (url) =>
      url.endsWith("/admin/roles")
        ? data([
            {
              name: "viewer",
              description: null,
              userCount: 1,
              isDefault: false,
              permissions: ["documents:read"],
            },
          ])
        : data({ message: "Recorded" }),
    );
    await screen.findByText("Review change");
    change(screen.getByLabelText("Role"), "viewer");
    change(screen.getByLabelText("User ID"), "bad");
    clickText("Review change");
    expect(screen.getByRole("alert")).toBeTruthy();
    change(screen.getByLabelText("User ID"), key);
    change(screen.getByLabelText("Role"), "viewer");
    change(screen.getByLabelText("Action"), action);
    clickText("Review change");
    fireEvent.click(
      screen.getByRole("button", {
        name: action === "assign" ? "Assign" : "Revoke",
      }),
    );
    await screen.findByText("Recorded");
    expect(
      fetcher.mock.calls.some(
        ([, o]) => o.method === (action === "assign" ? "POST" : "DELETE"),
      ),
    ).toBe(true);
  },
);
it.each([200, 409, 503])(
  "refreshes confidential decisions after status %s",
  async (status) => {
    const review = {
      id: key,
      status: "IN_REVIEW",
      priority: "HIGH",
      createdAt: doc.createdAt,
      slaDeadline: doc.updatedAt,
      confidence: 0.24,
    };
    const { fetcher } = mount(<Reviews />, (url) => {
      if (url.endsWith("/metrics"))
        return data({
          pending: 0,
          reviewing: 1,
          escalated: 0,
          approved: 0,
          rejected: 0,
          turnaroundSeconds: 0,
          approvalRate: 0,
          editRate: 0,
          slaCompliance: 1,
        });
      if (url.endsWith("/claim")) return data(review);
      if (url.endsWith("/decision"))
        return status === 200
          ? data({ status: "APPROVED" })
          : Response.json({}, { status });
      if (url.endsWith("/reviews")) return data([review]);
      return data({
        ...review,
        question: "Review question",
        generatedAnswer: "Private",
        sources: [source],
      });
    });
    await screen.findByText("Claim next");
    clickText("Claim next");
    change(await screen.findByLabelText("Proposed answer"), "Checked");
    change(screen.getByLabelText("Private feedback"), "Synthetic");
    clickText(status === 200 ? "Approve" : "Reject");
    await screen.findByText(
      status === 200
        ? /Decision recorded/
        : status === 409
          ? /Assignment or evidence changed/
          : /Decision unconfirmed/,
    );
    expect(screen.queryByDisplayValue("Checked")).toBeNull();
    expect(
      fetcher.mock.calls.filter(([url]) => url.endsWith("/decision")),
    ).toHaveLength(1);
  },
);
