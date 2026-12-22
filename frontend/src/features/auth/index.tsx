import { useState } from "react";
import {
  ArrowRight,
  Eye,
  EyeOff,
  FileText,
  MessagesSquare,
  ScanSearch,
} from "lucide-react";
import { register, signIn, type Session } from "../../shared/session";
import { Brand, Problem, useSubmitGuard } from "../../shared/ui";
export function Auth({
  onLogin,
  expired,
  message,
}: {
  onLogin: (s: Session) => void;
  expired: () => void;
  message: string;
}) {
  const [create, mode] = useState(false),
    [show, reveal] = useState(false),
    [busy, setBusy] = useState(false),
    [error, fail] = useState<unknown>(),
    [hint, setHint] = useState(message);
  const guard = useSubmitGuard();
  return (
    <main className="auth">
      <section className="intro">
        <Brand />
        <div className="stack">
          <div className="art" aria-hidden>
            <FileText />
            <MessagesSquare />
            <ScanSearch />
          </div>
          <h1>
            From documents
            <br />
            to <em>clear answers.</em>
          </h1>
          <p>
            Ask questions, compare findings and trace answers back to the
            passages that matter.
          </p>
        </div>
        <span>Document research workspace</span>
      </section>
      <section className="login">
        <Brand />
        <form
          className="stack"
          onSubmit={(e) => {
            const form = e.currentTarget;
            void guard(e, async () => {
              setBusy(true);
              fail(undefined);
              setHint("");
              const data = new FormData(form);
              const email = String(data.get("email")).trim(),
                password = String(data.get("password"));
              try {
                if (create) {
                  await register(email, password);
                  mode(false);
                  reveal(false);
                  setHint("Account created. Sign in to continue.");
                  (
                    form.elements.namedItem("password") as HTMLInputElement
                  ).value = "";
                } else onLogin(await signIn(email, password, expired));
              } catch (e) {
                fail(e);
              } finally {
                setBusy(false);
              }
            });
          }}
        >
          <h1>{create ? "Create your account" : "Welcome back"}</h1>
          <p className="muted">
            {create
              ? "Use a synthetic email address for this demo."
              : "Sign in to your research workspace."}
          </p>
          {hint && <p role="status">{hint}</p>}
          <label>
            Email address
            <input
              name="email"
              type="email"
              autoComplete="username"
              required
              placeholder="researcher@example.com"
            />
          </label>
          <label>
            Password
            <span className="row password">
              <input
                name="password"
                type={show ? "text" : "password"}
                required
                autoComplete={create ? "new-password" : "current-password"}
                minLength={create ? 8 : 1}
                maxLength={create ? 128 : undefined}
                pattern={create ? "(?=.*[A-Z])(?=.*[0-9]).{8,128}" : undefined}
                title={
                  create
                    ? "8–128 characters with an uppercase letter and number"
                    : undefined
                }
              />
              <button
                type="button"
                onClick={() => reveal(!show)}
                aria-label={show ? "Hide password" : "Show password"}
              >
                {show ? <EyeOff /> : <Eye />}
              </button>
            </span>
          </label>
          {create && (
            <small>
              Use 8–128 characters, an uppercase letter and a number.
            </small>
          )}
          <Problem error={error} />
          <button className="primary" disabled={busy}>
            {busy ? "Please wait…" : create ? "Create account" : "Sign in"}{" "}
            <ArrowRight />
          </button>
          <p className="text-center">
            {create ? "Already registered?" : "New to DocuChat?"}{" "}
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => {
                mode(!create);
                fail(undefined);
                setHint("");
                reveal(false);
              }}
            >
              {create ? "Sign in" : "Create account"}
            </button>
          </p>
          <small className="text-center">
            Synthetic demo only · Sessions end on reload
          </small>
        </form>
      </section>
    </main>
  );
}
