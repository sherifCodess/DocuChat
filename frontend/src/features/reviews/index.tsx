import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { result, segment, useSession } from "../../shared/session";
import { source, Evidence } from "../../shared/evidence";
import { Loading, Problem } from "../../shared/ui";
import { Failure } from "../../shared/errors";
import { useQueue, review } from "./access";
const assignment = review.extend({
  question: z.string(),
  generatedAnswer: z.string(),
  sources: z.array(source),
});
const metrics = z.object({
  pending: z.number(),
  reviewing: z.number(),
  escalated: z.number(),
  approved: z.number(),
  rejected: z.number(),
  turnaroundSeconds: z.number(),
  approvalRate: z.number(),
  editRate: z.number(),
  slaCompliance: z.number(),
});
type Decision = "APPROVED" | "REJECTED";
function Draft({
  item,
  done,
}: {
  item: string;
  done: (notice: string) => void;
}) {
  const s = useSession(),
    path = "/reviews/" + segment(item);
  const q = useQuery({
    queryKey: ["draft", item],
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: ({ signal }) => s.read(path, result(assignment), signal),
  });
  const [answer, set] = useState<string>(),
    [notes, note] = useState("");
  const decision = useMutation({
    mutationFn: (decision: Decision) =>
      s.write(path + "/decision", result(z.object({ status: z.string() })), {
        decision,
        editedAnswer: decision === "APPROVED" ? answer?.trim() : undefined,
        reviewerNotes: notes.trim() || undefined,
      }),
    onSuccess: (data) => done("Decision recorded · " + data.status),
    onError: (e) => {
      if (e instanceof Failure && [403, 404, 409].includes(e.status))
        done("Assignment or evidence changed. Check the refreshed queue.");
      else if (!(e instanceof Failure) || e.status === 0 || e.status >= 500)
        done(
          "Decision unconfirmed. Check the refreshed queue before trying again.",
        );
    },
  });
  if (q.error) return <Problem error={q.error} />;
  if (!q.data) return <Loading />;
  const d = q.data;
  return (
    <article className="box stack">
      <h2>Private assignment</h2>
      <p>{d.question}</p>
      <Evidence items={d.sources} />
      <label>
        Proposed answer
        <textarea
          rows={6}
          maxLength={10000}
          value={answer ?? d.generatedAnswer}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <label>
        Private feedback
        <textarea
          maxLength={2000}
          value={notes}
          onChange={(e) => note(e.target.value)}
        />
      </label>
      <Problem error={decision.error} />
      <div className="row flex-wrap">
        <button
          className="primary"
          disabled={decision.isPending || !(answer ?? d.generatedAnswer).trim()}
          onClick={() => decision.mutate("APPROVED")}
        >
          Approve
        </button>
        <button
          className="warn"
          disabled={decision.isPending}
          onClick={() => decision.mutate("REJECTED")}
        >
          Reject
        </button>
      </div>
    </article>
  );
}
export default function Reviews() {
  const s = useSession(),
    q = useQueue();
  const [active, select] = useState<string>(),
    [message, announce] = useState("");
  const stats = useQuery({
    queryKey: ["metrics"],
    queryFn: ({ signal }) =>
      s.read("/reviews/metrics", result(metrics), signal),
  });
  function refresh() {
    void s.client.invalidateQueries({ queryKey: ["reviews"] });
    void s.client.invalidateQueries({ queryKey: ["metrics"] });
  }
  const claim = useMutation({
    mutationFn: () => s.write("/reviews/claim", result(review.nullable())),
    onSuccess: (item) => {
      select(item?.id);
      announce(item ? "Assigned to you." : "No available assignments.");
      refresh();
    },
    onError: refresh,
  });
  if (q.error) return <Problem error={q.error} />;
  return (
    <section className="page stack">
      <h1>Reviews</h1>
      <details>
        <summary>Review metrics · cached for five minutes</summary>
        <Problem error={stats.error} />
        {stats.data && (
          <dl>
            {Object.entries(stats.data).map(([k, v]) => (
              <div className="row justify-between" key={k}>
                <dt>{k.replace(/([A-Z])/g, " $1")}</dt>
                <dd>
                  {/Rate|Compliance/.test(k)
                    ? (v * 100).toFixed(1) + "%"
                    : Math.round(v)}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </details>
      <div className="row">
        <button
          className="primary"
          disabled={claim.isPending || !!active}
          onClick={() => claim.mutate()}
        >
          Claim next
        </button>
        <button onClick={refresh}>Refresh queue</button>
      </div>
      <Problem error={claim.error} />
      <p role="status">{message}</p>
      {active &&
        q.data?.some((r) => r.id === active && r.status === "IN_REVIEW") && (
          <>
            <button onClick={() => select(undefined)}>Back to queue</button>
            <Draft
              key={active}
              item={active}
              done={(text) => {
                announce(text);
                select(undefined);
                refresh();
              }}
            />
          </>
        )}
      {!q.data?.length && <p>Queue empty.</p>}
      {q.data?.map((r) => (
        <div key={r.id} className="box stack">
          <h2>
            {r.priority} · {r.status.replace("_", " ")}
          </h2>
          <p>
            Confidence {Math.round(r.confidence * 100)}% · Due{" "}
            {new Date(r.slaDeadline).toLocaleString()}
          </p>
          {r.status === "IN_REVIEW" && r.id !== active && (
            <button onClick={() => select(r.id)}>Open assignment</button>
          )}
        </div>
      ))}
    </section>
  );
}
