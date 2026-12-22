import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState, lazy, Suspense } from "react";
import { Auth } from "./features/auth";
import { SessionContext, type Session } from "./shared/session";
import { Boundary, Loading, Notice } from "./shared/ui";
import { record } from "./shared/errors";
import "@fontsource-variable/inter/index.css";
import "./styles.css";
const Workspace = lazy(() => import("./pages/Workspace"));
function App() {
  const [session, set] = useState<Session>(),
    [message, notify] = useState(""),
    [accepted, accept] = useState(false);
  function end(text: string) {
    set(undefined);
    accept(false);
    notify(text);
    window.history.replaceState(null, "", "/");
  }
  function logout() {
    if (!session) return;
    end("Signed out on this device.");
    void session
      .logout()
      .catch(() =>
        notify("Signed out locally. Server revocation could not be confirmed."),
      );
  }
  if (!session)
    return (
      <Auth
        message={message}
        onLogin={(s) => {
          window.history.replaceState(null, "", "/");
          set(s);
        }}
        expired={() => end("Your session expired. Sign in again.")}
      />
    );
  if (!accepted)
    return (
      <main className="consent">
        <form
          className="stack box"
          onSubmit={(e) => {
            e.preventDefault();
            accept(true);
          }}
        >
          <h1>Before you begin</h1>
          <Notice />
          <label className="row">
            <input type="checkbox" required />I will use synthetic data only and
            meet the usage terms.
          </label>
          <button className="primary">Enter workspace</button>
          <button type="button" onClick={logout}>
            Sign out
          </button>
        </form>
      </main>
    );
  return (
    <SessionContext.Provider value={session}>
      <QueryClientProvider client={session.client}>
        <BrowserRouter>
          <Suspense fallback={<Loading />}>
            <Workspace logout={logout} />
          </Suspense>
        </BrowserRouter>
      </QueryClientProvider>
    </SessionContext.Provider>
  );
}
window.addEventListener("error", () => record({ kind: "startup" }));
window.addEventListener("unhandledrejection", () =>
  record({ kind: "request" }),
);
window.addEventListener("pageshow", (e) => {
  if (e.persisted) window.location.reload();
});
createRoot(document.getElementById("root")!).render(
  <Boundary>
    <App />
  </Boundary>,
);
