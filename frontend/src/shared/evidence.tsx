import { z } from "zod";
import { FileText } from "lucide-react";
import { id } from "./session";
export const source = z.object({
  index: z.number().int().positive(),
  documentId: id,
  documentTitle: z.string(),
  chunkId: z.string(),
  chunkIndex: z.number(),
  revision: z.number(),
  score: z.number(),
  tokenCount: z.number(),
  page: z.number().nullable(),
  startChar: z.number().nullable(),
  endChar: z.number().nullable(),
});
export type Source = z.infer<typeof source>;
export function Evidence({
  items,
  open,
}: {
  items: (Source | string)[];
  open?: (s: Source) => void;
}) {
  if (!items.length) return null;
  return (
    <section className="evidence">
      <h3>Sources</h3>
      {items.map((item, i) => {
        if (typeof item === "string")
          return (
            <p key={i}>
              <FileText className="inline" /> {item}
            </p>
          );
        const label =
          "Source " +
          item.index +
          " · " +
          item.documentTitle +
          (item.page == null ? "" : " · p. " + item.page) +
          " · Section " +
          (item.chunkIndex + 1);
        return open ? (
          <button
            className="chip"
            key={item.chunkId}
            onClick={() => open(item)}
          >
            <FileText />
            {label}
          </button>
        ) : (
          <p key={item.chunkId}>
            {label} · Revision {item.revision}
          </p>
        );
      })}
    </section>
  );
}
