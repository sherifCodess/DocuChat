import { useEffect, useState, lazy, Suspense, type ReactNode } from "react";
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from "react-router";
import {
  Moon,
  Sun,
  LogOut,
  Plus,
  Files,
  PanelLeft,
  PanelRight,
  ScanSearch,
  Brain,
  ClipboardCheck,
  ShieldCheck,
  Info,
} from "lucide-react";
import { Brand, Boundary, Loading, Modal, Notice, Problem } from "../shared/ui";
import { useSession } from "../shared/session";
import { useAccess } from "../shared/access";
import { History } from "../features/conversations/History";

import type { DocumentRef, Selection } from "../features/documents";
const Library = lazy(() =>
  import("../features/documents").then((m) => ({ default: m.Library })),
);
const Chat = lazy(() => import("../features/conversations"));
const Research = lazy(() => import("../features/research"));
const Memory = lazy(() => import("../features/memory"));
const Reviews = lazy(() => import("../features/reviews"));
const Admin = lazy(() => import("../features/admin"));
function media(query: string) {
  return window.matchMedia(query);
}
function useScreen(query: string) {
  const [wide, set] = useState(() => media(query).matches);
  useEffect(() => {
    const m = media(query);
    function update() {
      set(m.matches);
    }
    m.addEventListener("change", update);
    return () => m.removeEventListener("change", update);
  }, [query]);
  return wide;
}
function Gate({
  check,
  children,
}: {
  check: { isSuccess: boolean; isPending: boolean; error: unknown };
  children: ReactNode;
}) {
  if (check.isPending) return <Loading />;
  if (!check.isSuccess) return <Problem error={check.error} />;
  return children;
}
function Thread(props: Omit<React.ComponentProps<typeof Chat>, "thread">) {
  const { id } = useParams();
  return <Chat thread={id} {...props} />;
}
const names: Record<string, string> = {
  "/research": "Research",
  "/memory": "Memory",
  "/reviews": "Reviews",
  "/admin": "Role management",
};
export default function Workspace({ logout }: { logout: () => void }) {
  const s = useSession(),
    grants = useAccess(),
    navigate = useNavigate(),
    loc = useLocation();
  const wide = useScreen("(min-width: 1180px)"),
    medium = useScreen("(min-width: 860px)");
  const [left, showLeft] = useState(true),
    [right, showRight] = useState(true),
    [drawer, setDrawer] = useState<"left" | "right">();
  const [selection, select] = useState<Selection>(),
    [upload, toggleUpload] = useState(false),
    [notice, info] = useState(false);
  const [dark, theme] = useState(
    () => document.documentElement.dataset.theme === "dark",
  );
  const [doc, bind] = useState<DocumentRef>(),
    [generation, bump] = useState(0);
  const [contexts, setContexts] = useState<
    Record<string, { label: string; document?: DocumentRef }>
  >({});
  const thread = loc.pathname.startsWith("/chat/")
    ? loc.pathname.slice(6)
    : undefined;
  const allowed = (permission: string) =>
    grants.isSuccess && grants.data.permissions.includes(permission);
  const reviewer = grants.isSuccess && grants.data.reviewer;
  const admin = allowed("roles:manage");
  const read = allowed("documents:read");
  const history = allowed("conversations:read");
  const restricted = grants.data?.aiAccess === "restricted";
  const canSend = read && allowed("conversations:create") && !restricted;
  const canResearch = canSend && grants.data?.researchEnabled === true;
  const canUpload = allowed("documents:create");
  const gate = (ok: boolean, child: ReactNode) => (
    <Gate check={grants}>
      {ok ? (
        child
      ) : (
        <p className="box" role="status">
          Access unavailable for this account.
        </p>
      )}
    </Gate>
  );
  const title = thread
    ? (contexts[thread]?.label ?? "Conversation")
    : "New conversation";
  useEffect(() => {
    if (loc.pathname === "/admin" || loc.pathname === "/reviews")
      void s.client.invalidateQueries({ queryKey: ["permissions"] });
    setDrawer(undefined);
    document.querySelector<HTMLElement>("#workspace")?.focus();
  }, [loc.key, loc.pathname, s]);
  function showDocs(item?: Selection) {
    select(item);
    if (wide) showRight(true);
    else setDrawer("right");
  }
  function start(d?: DocumentRef) {
    bind(d);
    setDrawer(undefined);
    // Reset the composer once. A second, deferred navigation to the same
    // route would remount it after the first keystrokes.
    if (loc.pathname === "/") {
      bump((i) => i + 1);
      document.querySelector<HTMLElement>("#workspace")?.focus();
    } else {
      void navigate("/");
    }
  }
  function go(to: string) {
    setDrawer(undefined);
    void navigate(to);
  }
  function chat(id: string, label: string, document?: DocumentRef) {
    setContexts((old) => ({
      ...old,
      [id]: { label, document },
    }));
    bind(undefined);
    go("/chat/" + id);
  }
  const access = grants.error ? grants : null;
  const nav = (
    <div className="sidebar">
      <Brand />
      <button className="primary" onClick={() => start()}>
        <Plus />
        New conversation
      </button>
      <nav aria-label="Workspace">
        <button
          onClick={() => {
            setDrawer(undefined);
            showDocs();
          }}
        >
          <Files />
          Documents
        </button>
        {Object.entries(names).map(([path, label], i) =>
          (path === "/reviews" && !reviewer) ||
          (path === "/research" && !canResearch) ||
          (path === "/memory" && !history) ||
          (path === "/admin" && !admin) ? null : (
            <button
              key={path}
              aria-current={loc.pathname === path ? "page" : undefined}
              onClick={() => go(path)}
            >
              {
                [
                  <ScanSearch />,
                  <Brain />,
                  <ClipboardCheck />,
                  <ShieldCheck />,
                ][i]
              }
              {label}
            </button>
          ),
        )}
        {access && (
          <button onClick={() => void access.refetch()}>
            Retry access check
          </button>
        )}
      </nav>
      <Boundary>
        {history && (
          <History readDocuments={read} active={thread} choose={chat} />
        )}
      </Boundary>
      <footer>
        <button
          onClick={() => {
            theme(!dark);
            document.documentElement.dataset.theme = dark ? "light" : "dark";
          }}
        >
          {dark ? <Sun /> : <Moon />}
          {dark ? "Light mode" : "Dark mode"}
        </button>
        <div className="row">
          <b className="avatar">{s.user.email[0].toUpperCase()}</b>
          <span className="truncate grow">
            {s.user.email}
            <small>{s.user.tier}</small>
          </span>
          <button aria-label="Sign out" onClick={logout}>
            <LogOut />
          </button>
        </div>
      </footer>
    </div>
  );
  const library = !read ? (
    gate(false, null)
  ) : (
    <Boundary>
      <Suspense fallback={<Loading />}>
        <Library
          selection={selection}
          select={select}
          start={start}
          removed={(id) => {
            if (id === doc?.id) bind(undefined);
            setContexts((old) =>
              Object.fromEntries(
                Object.entries(old).map(([key, ctx]) => [
                  key,
                  ctx.document?.id === id ? { label: ctx.label } : ctx,
                ]),
              ),
            );
          }}
          manage={allowed("documents:delete")}
          lookup={allowed("users:manage")}
          canUpload={canUpload}
          canChat={canSend}
          upload={upload}
          toggleUpload={toggleUpload}
        />
      </Suspense>
    </Boundary>
  );
  const props = {
    doc: read ? (thread ? contexts[thread]?.document : doc) : undefined,
    canSend,
    canResearch,
    readDocuments: read,
    canUpload,
    restricted,
    clear: () => bind(undefined),
    open: (source: NonNullable<Selection["source"]>) =>
      showDocs({ source, title: source.documentTitle, id: source.documentId }),
    library: () => showDocs(),
    add: () => {
      showDocs();
      toggleUpload(true);
    },
    created: (id: string, label: string) => chat(id, label, doc),
  };
  return (
    <div className="shell">
      {medium && left && <aside className="navcol">{nav}</aside>}
      <div className="center">
        <header className="top row">
          <button
            aria-label="Toggle navigation"
            title="Navigation"
            onClick={() => (medium ? showLeft(!left) : setDrawer("left"))}
          >
            <PanelLeft />
          </button>
          <strong className="grow truncate">
            {names[loc.pathname] ?? (thread ? title : "New conversation")}
          </strong>
          <button
            className="subtle"
            aria-label="Synthetic demo information"
            onClick={() => info(true)}
          >
            <Info />
            <span className="hidden sm:inline">Synthetic demo</span>
          </button>
          <button
            aria-label="Toggle documents"
            title="Documents"
            onClick={() => (wide ? showRight(!right) : setDrawer("right"))}
          >
            <PanelRight />
          </button>
        </header>
        <main tabIndex={-1} id="workspace">
          <Boundary key={loc.key + generation}>
            <Suspense fallback={<Loading />}>
              <Routes>
                <Route
                  path="/"
                  element={gate(!thread || history, <Thread {...props} />)}
                />
                <Route
                  path="/chat/:id"
                  element={gate(!thread || history, <Thread {...props} />)}
                />
                <Route
                  path="/research"
                  element={gate(canResearch, <Research />)}
                />
                <Route path="/memory" element={gate(history, <Memory />)} />
                <Route path="/reviews" element={gate(reviewer, <Reviews />)} />
                <Route path="/admin" element={gate(admin, <Admin />)} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </Boundary>
        </main>
      </div>
      {wide && right && <aside className="doccol">{library}</aside>}
      {drawer && (
        <Modal
          title={drawer === "left" ? "Workspace" : "Document library"}
          side={drawer}
          close={() => setDrawer(undefined)}
        >
          {drawer === "left" ? nav : library}
        </Modal>
      )}
      {notice && (
        <Modal title="Data and privacy" close={() => info(false)}>
          <Notice />
        </Modal>
      )}
    </div>
  );
}
