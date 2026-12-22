import { z } from "zod";
import { useQuery } from "@tanstack/react-query";
import {
  id,
  list,
  result,
  segment,
  useSession,
  type Session,
} from "../../shared/session";
import { nextPoll } from "../../shared/ui";
import type { Source } from "../../shared/evidence";
const status = z.enum(["pending", "processing", "ready", "failed"]);
const doc = z.object({
  id,
  title: z.string(),
  status,
  filename: z.string().nullable(),
  chunkCount: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const detail = doc.extend({ revision: z.number(), content: z.string() });
export type DocumentRef = { id: string; title: string };
export type Selection = DocumentRef & { source?: Source; lookup?: boolean };
const state = z.object({
  status,
  indexed: z.boolean(),
  progress: z.number().nullable(),
  resumeAt: z.string().nullish(),
  error: z.string().nullable(),
});
export function useLibrary(filters: Record<string, string>, enabled = true) {
  const s = useSession();
  return useQuery({
    enabled,
    queryKey: ["documents", filters],
    queryFn: ({ signal }) =>
      s.read(
        "/documents?" + new URLSearchParams({ ...filters, limit: "10" }),
        list(doc),
        signal,
      ),
  });
}
export function useDetail(key: string) {
  const s = useSession(),
    queryKey = ["detail", key];
  return useQuery({
    queryKey,
    staleTime: 0,
    queryFn: ({ signal }) =>
      s.call(
        "/documents/" + segment(key),
        result(detail),
        { signal },
        s.client.getQueryData<{ data: z.infer<typeof detail>; etag?: string }>(
          queryKey,
        ),
      ),
  });
}
export function useProcessing(key: string, enabled = true) {
  const s = useSession();
  return useQuery({
    enabled,
    queryKey: ["status", key],
    queryFn: ({ signal }) =>
      s.read(
        "/documents/" + segment(key) + "/processing-status",
        result(state),
        signal,
      ),
    refetchInterval: (q) => {
      const { data, error, dataUpdateCount } = q.state;
      return !error && data && ["processing", "pending"].includes(data.status)
        ? nextPoll(dataUpdateCount, data.resumeAt)
        : false;
    },
  });
}
export function excerpt(text: string, revision: number, source: Source) {
  const { startChar: a, endChar: b } = source;
  if (
    revision !== source.revision ||
    a === null ||
    b === null ||
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    a < 0 ||
    b <= a ||
    b > text.length
  )
    return null;
  return text.slice(a, b);
}
export const formats: Record<string, string[]> = {
  pdf: ["application/pdf"],
  md: ["text/markdown", "text/plain"],
  txt: ["text/plain"],
};
export function fileError(file: File) {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (file.name.length > 255 || /[\\/:\p{Cc}]/u.test(file.name))
    return "Use a shorter file name without special characters.";
  if (
    !file.name.includes(".") ||
    !Object.hasOwn(formats, ext) ||
    (file.type && !formats[ext].includes(file.type))
  )
    return "Select a PDF, UTF-8 TXT or Markdown file with a matching type.";
  if (!file.size || file.size > 15000000)
    return "Choose a non-empty file up to 15,000,000 bytes.";
}
export function upload(
  s: Session,
  file: File | undefined,
  title: string,
  content: string,
  key: string,
  progress: (p: number) => void,
) {
  const form = new FormData();
  if (file)
    form.append(
      "file",
      file.type
        ? file
        : new File([file], file.name, {
            type: formats[file.name.split(".").pop()!.toLowerCase()][0],
          }),
    );
  return s.write(
    "/documents" + (file ? "/upload" : ""),
    result(z.object({ document: doc, jobId: z.string() })),
    file ? form : { title, content },
    { key, demo: true, progress },
  );
}
