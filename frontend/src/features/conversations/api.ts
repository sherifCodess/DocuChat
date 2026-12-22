import { z } from "zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { source } from "../../shared/evidence";
import { id, result, segment, list, useSession } from "../../shared/session";
import { nextPoll } from "../../shared/ui";
const conversation = z.object({
  id,
  title: z.string(),
  messageCount: z.number(),
  documentId: id.nullish(),
  documentTitle: z.string().nullish(),
});
const message = z.object({
  id,
  role: z.string(),
  content: z.string(),
  documentId: id.nullish(),
  humanReviewed: z.boolean().optional(),
  metadata: z
    .object({
      citations: z.array(source).optional(),
      available: z.boolean().optional(),
      reviewStatus: z.enum(["PENDING", "APPROVED", "REJECTED"]).nullish(),
    })
    .nullish(),
});
export type Message = z.infer<typeof message>;
export function useHistory(page: number) {
  const s = useSession();
  return useQuery({
    queryKey: ["history", page],
    queryFn: ({ signal }) =>
      s.read(
        "/conversations?page=" + page + "&limit=12",
        list(conversation),
        signal,
      ),
  });
}
export function useThread(key?: string) {
  const s = useSession();
  return useQuery({
    queryKey: ["messages", key],
    enabled: !!key,
    staleTime: 0,
    queryFn: ({ signal }) =>
      s.read(
        "/conversations/" + segment(key!) + "/messages",
        result(z.array(message)),
        signal,
      ),
    refetchInterval: (q) =>
      !q.state.error &&
      q.state.data?.some((m) => m.metadata?.reviewStatus === "PENDING")
        ? nextPoll(q.state.dataUpdateCount)
        : false,
  });
}
export function useSend(onCreated: (id: string) => void) {
  const s = useSession();
  return useMutation({
    mutationFn: async ({
      thread,
      content,
      documentId,
    }: {
      thread?: string;
      content: string;
      documentId?: string;
    }) => {
      let key = thread;
      if (!key) {
        const created = await s.write(
          "/conversations",
          result(z.object({ id })),
          { title: Array.from(content).slice(0, 80).join(""), documentId },
          { demo: true },
        );
        key = created.id;
        onCreated(key);
      }
      const pair = await s.write(
        "/conversations/" + segment(key) + "/messages",
        result(z.object({ userMessage: message, assistantMessage: message })),
        { content },
        { demo: true },
      );
      await s.client.cancelQueries({ queryKey: ["messages", key] });
      s.client.setQueryData<Message[]>(["messages", key], (old = []) => [
        ...old.filter(
          (m) =>
            m.id !== pair.userMessage.id && m.id !== pair.assistantMessage.id,
        ),
        pair.userMessage,
        pair.assistantMessage,
      ]);
      return key;
    },
    onSettled: () => {
      void s.client.invalidateQueries({ queryKey: ["history"] });
    },
  });
}
