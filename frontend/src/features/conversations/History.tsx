import { useState } from "react";
import { MessageSquare } from "lucide-react";
import { Loading, Pager, Problem } from "../../shared/ui";
import { useHistory } from "./api";
export function History({
  active,
  readDocuments = true,
  choose,
}: {
  active?: string;
  readDocuments?: boolean;
  choose: (
    id: string,
    title: string,
    document?: { id: string; title: string },
  ) => void;
}) {
  const [page, set] = useState(1),
    q = useHistory(page);
  return (
    <section className="history">
      <h3>Conversations</h3>
      <Problem error={q.error} />
      {q.error && (
        <button onClick={() => void q.refetch()}>Retry history</button>
      )}
      {q.isPending && <Loading />}
      {q.data && !q.error && (
        <>
          {!q.data.data.length && <small>Your chats will appear here.</small>}
          {q.data.data.map((c) => (
            <button
              key={c.id}
              aria-current={active === c.id ? "page" : undefined}
              onClick={() =>
                choose(
                  c.id,
                  c.title,
                  readDocuments && c.documentId && c.documentTitle
                    ? { id: c.documentId, title: c.documentTitle }
                    : undefined,
                )
              }
            >
              <MessageSquare />
              <span className="truncate">
                {c.title}
                {readDocuments && c.documentId && c.documentTitle && (
                  <small className="block truncate">{c.documentTitle}</small>
                )}
              </span>
            </button>
          ))}
          <Pager meta={q.data.meta} change={set} />
        </>
      )}
    </section>
  );
}
