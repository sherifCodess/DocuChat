import {
  Component,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type FormEvent,
} from "react";
import {
  ChevronLeft,
  ChevronRight,
  X,
  Copy,
  Check,
  BookOpen,
} from "lucide-react";
import { describe, record } from "./errors";
type Content = { children: ReactNode };
export class Boundary extends Component<Content, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    record({ kind: "render" });
  }
  render() {
    return this.state.failed ? (
      <div className="box" role="alert">
        This view could not load.{" "}
        <button onClick={() => this.setState({ failed: false })}>
          Try again
        </button>
      </div>
    ) : (
      this.props.children
    );
  }
}
export function Problem({ error }: { error: unknown }) {
  return error ? (
    <p className="problem" role="alert">
      {describe(error)}
    </p>
  ) : null;
}
export function Loading() {
  return (
    <div role="status" className="skeleton">
      Loading…
    </div>
  );
}
export function Modal({
  title,
  close,
  children,
  side,
}: { title: string; close: () => void; side?: "left" | "right" } & Content) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useLayoutEffect(() => {
    const d = ref.current!,
      origin = document.activeElement;
    d.showModal();
    return () => {
      d.close();
      if (origin instanceof HTMLElement && origin.isConnected) origin.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={heading}
      className={side}
      onCancel={(e) => {
        e.stopPropagation();
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="modalBody">
        <header className="row">
          <h2 id={heading} className="grow">
            {title}
          </h2>
          <button aria-label="Close" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
export function Confirm({
  title,
  children,
  action,
  busy,
  confirm,
  close,
  error,
}: {
  title: string;
  action: string;
  busy: boolean;
  confirm: () => void;
  close: () => void;
  error: unknown;
} & Content) {
  return (
    <Modal
      title={title}
      close={() => {
        if (!busy) close();
      }}
    >
      {children}
      <Problem error={error} />
      <footer className="row justify-end">
        <button disabled={busy} onClick={close}>
          Cancel
        </button>
        <button className="danger" disabled={busy} onClick={confirm}>
          {busy ? "Working…" : action}
        </button>
      </footer>
    </Modal>
  );
}
export function Pager({
  meta,
  change,
}: {
  meta: { page: number; limit: number; total: number };
  change: (n: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(meta.total / meta.limit));
  return pages <= 1 && meta.page === 1 ? null : (
    <div className="row justify-between">
      <button
        aria-label="Previous page"
        disabled={meta.page === 1}
        onClick={() => change(meta.page - 1)}
      >
        <ChevronLeft />
      </button>
      <small>
        {meta.page} / {pages}
      </small>
      <button
        aria-label="Next page"
        disabled={meta.page >= pages}
        onClick={() => change(meta.page + 1)}
      >
        <ChevronRight />
      </button>
    </div>
  );
}
export function Brand() {
  return (
    <span className="brand">
      <img src="/mark.svg" width="34" height="34" alt="" />
      DocuChat
    </span>
  );
}
export function CopyText({ text }: { text: string }) {
  const [label, set] = useState("Copy");
  return (
    <button
      className="subtle"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          set("Copied");
        } catch {
          set("Select text to copy");
        }
      }}
    >
      {label === "Copied" ? <Check /> : <Copy />}
      <span aria-live="polite">{label}</span>
    </button>
  );
}
export function Notice() {
  return (
    <div className="notice stack">
      <h3>
        <BookOpen className="inline" /> Synthetic demo only
      </h3>
      <p>
        Use fictional, non-sensitive documents and prompts. Never submit real
        work, credentials, personal or confidential information.
      </p>
      <p>
        For adults using this demo for professional or business purposes in
        eligible regions only. Unpaid AI access is unavailable in the EEA,
        Switzerland and the UK.
      </p>
      <p>
        Only approved demonstration accounts can use live AI. Registration and
        consent alone do not grant access. When enabled, Google’s unpaid Gemini
        API receives questions, document titles and passages, history, summaries
        and preferences. Google may use inputs and answers to improve products.
        Human reviewers may read them.
      </p>
      <p>
        DocuChat stores uploads, chats, feedback and memories. Authorized
        reviewers can read flagged questions and drafts. Free quotas may delay
        processing. AI can be wrong. Check each citation.
      </p>
      <a
        href="https://ai.google.dev/gemini-api/terms"
        target="_blank"
        rel="noreferrer noopener"
      >
        Gemini terms and eligibility
      </a>
    </div>
  );
}
export function useSubmitGuard() {
  const lock = useRef(false);
  return async (e: FormEvent<HTMLFormElement>, fn: () => Promise<void>) => {
    e.preventDefault();
    if (lock.current) return;
    lock.current = true;
    try {
      await fn();
    } finally {
      lock.current = false;
    }
  };
}
export function nextPoll(count: number, resumeAt?: string | null) {
  if (count >= 8) return false;
  const wait = resumeAt ? Date.parse(resumeAt) - Date.now() : 0;
  return Number.isFinite(wait) && wait < 2147483647
    ? Math.max(wait, Math.min(30000, 1500 * 2 ** (count - 1)))
    : false;
}
