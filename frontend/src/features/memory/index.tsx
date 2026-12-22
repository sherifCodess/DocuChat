import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { z } from "zod";
import { useSession, result, deleted, segment, id } from "../../shared/session";
import { Confirm, Loading, Problem } from "../../shared/ui";
const memory = z.object({
  id,
  type: z.string(),
  content: z.string(),
  importance: z.number(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
});
export default function Memory() {
  const s = useSession(),
    [item, choose] = useState<z.infer<typeof memory>>();
  const q = useQuery({
    queryKey: ["memory"],
    queryFn: ({ signal }) => s.read("/memory", result(z.array(memory)), signal),
  });
  const remove = useMutation({
    mutationFn: (key: string) =>
      s.write("/memory/" + segment(key), deleted, undefined, {
        method: "DELETE",
      }),
    onSuccess: async () => {
      choose(undefined);
      await s.client.invalidateQueries({ queryKey: ["memory"] });
    },
  });
  return (
    <section className="page stack">
      <h1>Memory</h1>
      <p>
        Saved details help personalize your answers. Deleting a memory leaves
        the original conversation and summaries intact.
      </p>
      <Problem error={q.error} />
      {q.isPending && <Loading />}
      {remove.isSuccess && <p role="status">Memory deleted.</p>}
      {!q.error && q.data?.length === 0 && (
        <p className="box">No saved memories yet.</p>
      )}
      {!q.error &&
        q.data?.map((m) => (
          <article className="box stack" key={m.id}>
            <div className="row justify-between">
              <h2>{m.type}</h2>
              <button
                className="warn"
                onClick={() => {
                  remove.reset();
                  choose(m);
                }}
              >
                <Trash2 />
                Delete memory
              </button>
            </div>
            <p>{m.content}</p>
            <small>
              Importance {m.importance} · Saved{" "}
              {new Date(m.createdAt).toLocaleDateString()} ·{" "}
              {m.expiresAt
                ? "Expires " + new Date(m.expiresAt).toLocaleDateString()
                : "No expiry"}
            </small>
          </article>
        ))}
      {item && (
        <Confirm
          title="Delete memory?"
          action="Delete"
          close={() => choose(undefined)}
          confirm={() => remove.mutate(item.id)}
          busy={remove.isPending}
          error={remove.error}
        >
          {item.content}
        </Confirm>
      )}
    </section>
  );
}
