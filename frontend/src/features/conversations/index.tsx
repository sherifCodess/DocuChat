import { lazy, useState, useRef, useEffect, Suspense } from "react";
import {
  ArrowUp,
  BookOpenText,
  FilePlus2,
  Lightbulb,
  ScanSearch,
  Sparkles,
  Files,
  X,
  RotateCw,
} from "lucide-react";
import { useNavigate } from "react-router";
import { Loading, Problem, useSubmitGuard } from "../../shared/ui";
import { Evidence, type Source } from "../../shared/evidence";
import { useSend, useThread, type Message } from "./api";
const Answer = lazy(() => import("../../shared/markdown"));
type Props = {
  thread?: string;
  canSend?: boolean;
  canResearch?: boolean;
  readDocuments?: boolean;
  canUpload?: boolean;
  restricted?: boolean;
  doc?: { id: string; title: string };
  clear: () => void;
  open: (s: Source) => void;
  library: () => void;
  add: () => void;
  created: (id: string, title: string) => void;
};
function Bubble({
  m,
  open,
  readDocuments,
}: {
  m: Message;
  open: Props["open"];
  readDocuments: boolean;
}) {
  const state = m.metadata?.reviewStatus;
  if (m.role === "user") return <div className="question">{m.content}</div>;
  if (m.role !== "assistant") return null;
  return (
    <article className="reply stack">
      <h3 className="row">
        <img src="/mark.svg" alt="" width="26" height="26" />
        DocuChat
      </h3>
      {state === "PENDING" ? (
        <p role="status">Awaiting human review. Check back for a decision.</p>
      ) : (
        <>
          {state === "REJECTED" ? (
            <p role="status">Answer rejected. Try a more specific question.</p>
          ) : (
            <>
              {state === "APPROVED" && (
                <p className="badge" role="status">
                  Approved by a reviewer
                </p>
              )}
              {m.metadata?.available === false && (
                <p role="status">AI is unavailable. Your question was saved.</p>
              )}
              <Suspense fallback={<Loading />}>
                <Answer content={m.content} />
              </Suspense>
              {readDocuments && (
                <Evidence items={m.metadata?.citations ?? []} open={open} />
              )}
            </>
          )}
        </>
      )}
    </article>
  );
}
export default function Chat({
  thread,
  doc,
  canSend = true,
  canResearch = true,
  readDocuments = true,
  canUpload = true,
  restricted = false,
  clear,
  open,
  library,
  add,
  created,
}: Props) {
  const [draft, edit] = useState(""),
    [createdKey, setKey] = useState<string>();
  const input = useRef<HTMLTextAreaElement>(null),
    bottom = useRef<HTMLDivElement>(null);
  const navigate = useNavigate(),
    guard = useSubmitGuard();
  const key = thread ?? createdKey;
  const send = useSend(setKey);
  // A newly created thread is empty until the first message pair commits.
  // Keep its ID for retries without racing that write with an empty read.
  const q = useThread(thread ?? (send.isPending ? undefined : createdKey));
  const [visible, expand] = useState(40);
  const busy = send.isPending;
  const messages = q.data ?? [];
  const pending = messages.some((m) => m.metadata?.reviewStatus === "PENDING");
  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: "end" });
  }, [messages.length, busy]);
  function prompt(text: string) {
    edit(text);
    input.current?.focus();
  }
  return (
    <div className="chat">
      <div className="stream">
        <div className="reading">
          {key && q.isPending && !busy && <Loading />}
          {key && !q.error && messages.length > visible && (
            <button onClick={() => expand((n) => n + 40)}>
              Show earlier messages ({messages.length - visible})
            </button>
          )}
          <Problem error={q.error} />
          {!key && !busy && (
            <div className="welcome">
              <div className="spark">
                <Sparkles />
              </div>
              <h1>What would you like to explore?</h1>
              {canSend ? (
                <>
                  <p>
                    Ask about your documents and check the sources behind each
                    answer.
                  </p>
                  <div className="suggest">
                    <button
                      onClick={() =>
                        prompt(
                          "Summarize the main findings and cite the supporting passages.",
                        )
                      }
                    >
                      <BookOpenText />
                      Summarize
                    </button>
                    <button
                      onClick={() =>
                        prompt(
                          "Explain the key concepts and give examples from the documents.",
                        )
                      }
                    >
                      <Lightbulb />
                      Explain concepts
                    </button>
                    {canResearch && (
                      <button onClick={() => void navigate("/research")}>
                        <ScanSearch />
                        Research
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <p>
                  Browse the documents and conversations available to your
                  account.
                </p>
              )}
            </div>
          )}
          {key &&
            !q.error &&
            messages
              .slice(-visible)
              .map((m) => (
                <Bubble
                  readDocuments={readDocuments}
                  key={m.id}
                  m={m}
                  open={open}
                />
              ))}
          {key && !q.isPending && !busy && !messages.length && !q.error && (
            <p>Ask the first question in this conversation.</p>
          )}
          {busy && (
            <>
              <div className="question">{draft}</div>
              <p className="muted" role="status">
                Waiting for an answer…
              </p>
            </>
          )}
          {key && !busy && (pending || send.error || q.error) && (
            <button onClick={() => void q.refetch()}>
              <RotateCw />
              Refresh messages
            </button>
          )}
          <div ref={bottom} />
        </div>
      </div>
      <div className="compose reading">
        {!canSend && (
          <p role="status" className="box">
            {restricted
              ? "Live AI is limited to approved synthetic demo accounts."
              : "You do not have permission to send messages."}
          </p>
        )}
        <Problem error={send.error} />
        <form
          onSubmit={(e) =>
            void guard(e, async () => {
              const content = draft.trim();
              if (
                !content ||
                busy ||
                !canSend ||
                (key && (q.error || q.isPending))
              )
                return;
              try {
                const sent = await send.mutateAsync({
                  thread: key,
                  content,
                  documentId: doc?.id,
                });
                edit("");
                if (!bottom.current) return;
                if (!thread) created(sent, content.slice(0, 80));
              } catch {
                /* Mutation error remains visible and draft is retained. */
              }
            })
          }
        >
          <textarea
            aria-label="Message"
            disabled={!canSend}
            placeholder="Ask a question about your documents…"
            rows={2}
            maxLength={10000}
            ref={input}
            value={draft}
            readOnly={busy}
            onChange={(e) => edit(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                if (!busy) e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className="row">
            {!key && (
              <button
                type="button"
                onClick={add}
                disabled={busy}
                aria-label="Add a document"
                hidden={!canUpload}
              >
                <FilePlus2 />
              </button>
            )}
            {doc && key ? (
              <span className="row context truncate" title={doc.title}>
                <Files />
                <span className="truncate">{doc.title}</span>
              </span>
            ) : doc ? (
              <button
                type="button"
                className="context"
                disabled={!!key || busy}
                onClick={clear}
                title={key ? "Bound document" : "Clear document"}
              >
                <Files />
                <span className="truncate">{doc.title}</span>
                {!key && <X />}
              </button>
            ) : key ? (
              <small>Conversation context</small>
            ) : (
              <button type="button" className="context" onClick={library}>
                <Files />
                All indexed documents
              </button>
            )}
            <button
              className="primary send"
              aria-label="Send message"
              disabled={
                !canSend ||
                busy ||
                !draft.trim() ||
                !!(key && (q.error || q.isPending))
              }
            >
              <ArrowUp />
            </button>
          </div>
        </form>
        <small>
          Only synthetic prompts · AI can make mistakes. Verify sources.
        </small>
      </div>
    </div>
  );
}
