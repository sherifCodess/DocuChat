import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  FileText,
  UploadCloud,
  ArrowLeft,
  Trash2,
  ArrowUpDown,
  Search,
  FolderOpen,
  RotateCw,
} from "lucide-react";
import { deleted, id, segment, useSession } from "../../shared/session";
import { Confirm, Loading, Pager, Problem } from "../../shared/ui";
import {
  excerpt,
  useDetail,
  useLibrary,
  useProcessing,
  type Selection,
  type DocumentRef,
} from "./api";
import { Upload } from "./Upload";
export type { Selection, DocumentRef };
type Props = {
  selection?: Selection;
  select: (d?: Selection) => void;
  start: (d: DocumentRef) => void;
  removed: (id: string) => void;
  manage: boolean;
  lookup?: boolean;
  canUpload?: boolean;
  canChat?: boolean;
  upload: boolean;
  toggleUpload: (open: boolean) => void;
};
export function Library(props: Props) {
  const { selection, select, toggleUpload } = props;
  const [invalid, setInvalid] = useState(false);
  const [filters, update] = useState<Record<string, string>>({
    page: "1",
    sortBy: "createdAt",
    sortOrder: "desc",
  });
  const s = useSession(),
    q = useLibrary(filters, !selection);
  function filter(name: string, value: string) {
    const next: Record<string, string> = {
      ...filters,
      page: "1",
      [name]: value,
    };
    if (!value) delete next[name];
    update(next);
  }
  return (
    <div className="stack library">
      {selection ? (
        <Reader key={selection.id} {...props} item={selection} />
      ) : (
        <>
          <div className="row">
            <h2 className="grow">
              Documents {q.data && <small>{q.data.meta.total}</small>}
            </h2>
            <button
              aria-label="Refresh documents"
              onClick={() => void q.refetch()}
            >
              <RotateCw />
            </button>
          </div>
          <button
            disabled={props.canUpload === false}
            className="outline accent"
            onClick={() => toggleUpload(true)}
          >
            <UploadCloud />
            Add document
          </button>
          <form
            className="row search"
            onSubmit={(e) => {
              e.preventDefault();
              filter(
                "search",
                String(new FormData(e.currentTarget).get("search")).trim(),
              );
            }}
          >
            <input
              type="search"
              name="search"
              defaultValue={filters.search}
              placeholder="Search titles"
              aria-label="Search titles"
              maxLength={200}
              onChange={(e) => {
                if (!e.target.value) filter("search", "");
              }}
            />
            <button aria-label="Search">
              <Search />
            </button>
          </form>
          <div className="row">
            <select
              aria-label="Filter by status"
              value={filters.status ?? ""}
              onChange={(e) => filter("status", e.target.value)}
            >
              <option value="">All states</option>
              {["pending", "processing", "ready", "failed"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <select
              aria-label="Sort by"
              value={filters.sortBy}
              onChange={(e) => filter("sortBy", e.target.value)}
            >
              <option value="createdAt">Date</option>
              <option value="title">Title</option>
              <option value="chunkCount">Sections</option>
            </select>
            <button
              aria-label={"Order " + filters.sortOrder + ", reverse order"}
              onClick={() =>
                filter(
                  "sortOrder",
                  filters.sortOrder === "asc" ? "desc" : "asc",
                )
              }
            >
              <ArrowUpDown />
            </button>
          </div>
          {props.lookup && (
            <details>
              <summary>Open by document ID</summary>
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  const key = String(
                    new FormData(e.currentTarget).get("key"),
                  ).trim();
                  const valid = id.safeParse(key).success;
                  setInvalid(!valid);
                  if (valid)
                    select({ id: key, title: "Document lookup", lookup: true });
                }}
              >
                <label>
                  Document ID
                  <input name="key" required />
                </label>
                {invalid && <p role="alert">Enter a valid document ID.</p>}
                <button className="outline">Open document</button>
              </form>
            </details>
          )}
          <Problem error={q.error} />
          {q.isPending && <Loading />}
          {q.data && !q.error && (
            <>
              {q.data.data.length === 0 && (
                <div className="empty">
                  <FolderOpen />
                  <h3>
                    {filters.search || filters.status
                      ? "No matches"
                      : "Your library is empty"}
                  </h3>
                  <p>
                    {filters.search || filters.status
                      ? "Try another filter."
                      : "Add a synthetic file to start exploring."}
                  </p>
                </div>
              )}
              {q.data.data.map((d) => (
                <button key={d.id} className="file" onClick={() => select(d)}>
                  <FileText />
                  <span>
                    {d.title}
                    <small>
                      {d.status} · {d.chunkCount}{" "}
                      {d.chunkCount === 1 ? "section" : "sections"}
                    </small>
                  </span>
                </button>
              ))}
              <Pager
                meta={q.data.meta}
                change={(p) => filter("page", String(p))}
              />
            </>
          )}
        </>
      )}
      {props.canUpload !== false && props.upload && (
        <Upload
          close={() => toggleUpload(false)}
          saved={(d) => {
            toggleUpload(false);
            update({ page: "1", sortBy: "createdAt", sortOrder: "desc" });
            select(d);
            void s.client.invalidateQueries({
              queryKey: ["documents"],
              refetchType: "none",
            });
          }}
        />
      )}
    </div>
  );
}
function ExtractedText({ text }: { text: string }) {
  const [end, more] = useState(12000);
  const cut =
    end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))
      ? end - 1
      : end;
  return (
    <>
      <p className="whitespace-pre-wrap">{text.slice(0, cut)}</p>
      {cut < text.length && (
        <button onClick={() => more((n) => n + 12000)}>Show more text</button>
      )}
    </>
  );
}
function focusPassage(element: HTMLDivElement | null) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView?.({ block: "nearest" });
}
function Reader({
  item,
  select,
  start,
  removed,
  manage,
  canChat,
}: Props & { item: Selection }) {
  const s = useSession(),
    p = useProcessing(item.id, !item.lookup),
    q = useDetail(item.id);
  const [confirm, ask] = useState(false);
  const del = useMutation({
    mutationFn: () =>
      s.write("/documents/" + segment(item.id), deleted, undefined, {
        method: "DELETE",
      }),
    onSuccess: () => {
      for (const key of ["status", "detail"])
        s.client.removeQueries({ queryKey: [key, item.id] });
      void s.client.invalidateQueries({ queryKey: ["documents"] });
      void s.client.invalidateQueries({ queryKey: ["history"] });
      removed(item.id);
      select();
    },
  });
  const data = q.data?.data,
    state = p.data;
  useEffect(() => {
    if (
      state &&
      ["ready", "failed"].includes(state.status) &&
      data &&
      state.status !== data.status
    ) {
      void s.client.invalidateQueries({ queryKey: ["detail", item.id] });
      void s.client.invalidateQueries({ queryKey: ["documents"] });
    }
  }, [data?.status, state?.status, s, item.id]);
  const quote =
    item.source && data
      ? excerpt(data.content, data.revision, item.source)
      : null;
  return (
    <>
      <button className="self-start" onClick={() => select()}>
        <ArrowLeft />
        Library
      </button>
      <h2>{!q.error && data ? data.title : item.title}</h2>
      <Problem error={q.error ?? p.error} />
      {q.isPending && <Loading />}
      {!item.lookup && (
        <div role="status" className="box">
          {state && (
            <>
              <strong>{state.status}</strong>
              {state.status === "ready"
                ? state.indexed
                  ? " · Indexed"
                  : " · Readable only"
                : state.resumeAt
                  ? " · Quota delayed until " +
                    new Date(state.resumeAt).toLocaleString()
                  : state.status === "failed"
                    ? " · Processing failed. Check the format and limits, then upload a corrected file."
                    : typeof state.progress === "number"
                      ? " · " + state.progress + "%"
                      : " · Waiting for worker"}
            </>
          )}
          <button
            disabled={
              p.isFetching ||
              Boolean(
                state?.resumeAt && Date.parse(state.resumeAt) > Date.now(),
              )
            }
            onClick={() => {
              void p.refetch();
              void q.refetch();
            }}
          >
            <RotateCw />
            Check status
          </button>
        </div>
      )}
      {data && !q.error && (
        <>
          {item.source && (
            <div
              className="quote"
              role="region"
              aria-label="Source passage"
              tabIndex={-1}
              ref={focusPassage}
            >
              <h3>
                Source {item.source.index}
                {item.source.page !== null ? " · Page " + item.source.page : ""}
              </h3>
              <p>{quote ?? "No verified passage for this revision."}</p>
            </div>
          )}
          {!item.lookup && state?.status === "ready" && (
            <button
              className="primary"
              disabled={canChat === false}
              onClick={() =>
                canChat !== false && start({ id: item.id, title: data.title })
              }
            >
              Start document chat
            </button>
          )}
          <small>
            {data.chunkCount} {data.chunkCount === 1 ? "section" : "sections"} ·
            Revision {data.revision} ·{" "}
            {new Date(data.createdAt).toLocaleDateString()}
          </small>
          {data.content && (
            <details open={!item.source}>
              <summary>Extracted text</summary>
              <ExtractedText
                key={item.id + ":" + data.revision}
                text={data.content}
              />
            </details>
          )}
          {manage && (
            <button className="warn" onClick={() => ask(true)}>
              <Trash2 />
              Delete document
            </button>
          )}
        </>
      )}
      {manage && confirm && (
        <Confirm
          title="Delete document?"
          action="Delete"
          busy={del.isPending}
          confirm={() => del.mutate()}
          close={() => ask(false)}
          error={del.error}
        >
          Remove “{data?.title ?? item.title}” from the library? Its citations
          may become unavailable.
        </Confirm>
      )}
    </>
  );
}
