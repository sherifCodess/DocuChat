import { useRef, useState } from "react";
import { CloudUpload } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { Modal, Problem, useSubmitGuard } from "../../shared/ui";
import { useSession } from "../../shared/session";
import { Failure } from "../../shared/errors";
import { fileError, upload, type DocumentRef } from "./api";
export function Upload({
  close,
  saved,
}: {
  close: () => void;
  saved: (doc: DocumentRef) => void;
}) {
  const s = useSession(),
    guard = useSubmitGuard(),
    picker = useRef<HTMLInputElement>(null);
  const [text, mode] = useState(false),
    [file, select] = useState<File>(),
    [title, name] = useState(""),
    [content, edit] = useState(""),
    [issue, set] = useState(""),
    [percent, progress] = useState<number>();
  const key = useRef("");
  const mutation = useMutation({
    mutationFn: () =>
      upload(s, file, title.trim(), content, key.current, progress),
  });
  function reset() {
    key.current = "";
    progress(undefined);
    set("");
    mutation.reset();
  }
  function choose(files: FileList | null) {
    if (mutation.isPending) return;
    reset();
    const item = files?.[0];
    const reason =
      item && files?.length === 1
        ? fileError(item)
        : "Select exactly one file.";
    set(reason ?? "");
    select(reason ? undefined : item);
  }
  const tooLarge =
    text &&
    new TextEncoder().encode(JSON.stringify({ title: title.trim(), content }))
      .length > 102400;
  const busy = mutation.isPending;
  return (
    <Modal
      title="Add a document"
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        className="stack"
        onSubmit={(e) =>
          void guard(e, async () => {
            if (tooLarge) return;
            if (!key.current) key.current = crypto.randomUUID();
            progress(undefined);
            try {
              const { document } = await mutation.mutateAsync();
              saved(document);
            } catch (err) {
              if (err instanceof Failure && err.savedId)
                saved({
                  id: err.savedId,
                  title: "Schedule unconfirmed · " + (file?.name || title),
                });
            }
          })
        }
      >
        <fieldset disabled={busy} className="stack">
          <div className="row">
            <button
              type="button"
              aria-pressed={!text}
              onClick={() => {
                mode(false);
                reset();
              }}
            >
              Upload file
            </button>
            <button
              type="button"
              aria-pressed={text}
              onClick={() => {
                mode(true);
                select(undefined);
                reset();
              }}
            >
              Paste text
            </button>
          </div>
          {text ? (
            <>
              <label>
                Title
                <input
                  value={title}
                  onChange={(e) => {
                    reset();
                    name(e.target.value);
                  }}
                  maxLength={500}
                  required
                />
              </label>
              <label>
                Document text
                <textarea
                  rows={6}
                  required
                  value={content}
                  onChange={(e) => {
                    reset();
                    edit(e.target.value);
                  }}
                />
              </label>
              <small>
                {tooLarge ? (
                  <span role="alert">
                    This request exceeds 100 KiB. Upload a TXT file instead.
                  </span>
                ) : (
                  "For longer text use a file. JSON requests are limited to 100 KiB."
                )}
              </small>
            </>
          ) : (
            <>
              <input
                type="file"
                hidden
                ref={picker}
                accept=".pdf,.txt,.md"
                onChange={(e) => {
                  choose(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                className="drop"
                onClick={() => picker.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  choose(e.dataTransfer.files);
                }}
              >
                <CloudUpload />
                {file?.name ?? "Choose a file or drop it here"}
              </button>
              <small>
                PDF, TXT or MD · 15 MB maximum · Up to 300 PDF pages and 300,000
                extracted characters. PDFs need selectable text.
              </small>
            </>
          )}
          {issue && (
            <p className="problem" role="alert">
              {issue}
            </p>
          )}
          <label className="row">
            <input type="checkbox" required />
            This document contains only synthetic, non-sensitive data.
          </label>
        </fieldset>
        {busy && (
          <div role="status">
            {percent === undefined
              ? "Sending…"
              : percent === 100
                ? "Transferred. Waiting for confirmation…"
                : "Uploading " + percent + "%"}
            <progress max="100" value={percent} aria-label="Upload progress" />
          </div>
        )}
        <Problem error={mutation.error} />
        <button
          className="primary"
          disabled={
            busy ||
            (text
              ? tooLarge ||
                !title.trim() ||
                !content.trim() ||
                Array.from(content).length > 300000
              : !file)
          }
        >
          {busy ? "Sending…" : "Add to library"}
        </button>
      </form>
    </Modal>
  );
}
