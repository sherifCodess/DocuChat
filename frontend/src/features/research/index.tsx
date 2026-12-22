import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { z } from "zod";
import { ScanSearch } from "lucide-react";
import { result, useSession } from "../../shared/session";
import { Problem, useSubmitGuard } from "../../shared/ui";
import Answer from "../../shared/markdown";
import { Evidence } from "../../shared/evidence";
const research = result(
  z.object({
    answer: z.string(),
    sources: z.array(z.string()),
    confidence: z.string(),
    metadata: z.object({
      terminationReason: z.enum([
        "completed",
        "iteration_limit",
        "cost_limit",
        "timeout",
        "error",
      ]),
    }),
  }),
);
const reason = {
  completed: "Complete",
  iteration_limit: "Step limit reached",
  cost_limit: "Budget limit reached",
  timeout: "Time limit reached",
  error: "Could not finish research",
};
export default function Research() {
  const s = useSession(),
    guard = useSubmitGuard(),
    [question, set] = useState("");
  const q = useMutation({
    mutationFn: () =>
      s.write(
        "/agent/research",
        research,
        { question: question.trim() },
        { demo: true },
      ),
  });
  return (
    <section className="page stack">
      <h1>Research</h1>
      <p>
        Explore a question across your indexed documents. Results remain here
        until you leave this view.
      </p>
      <form
        className="stack"
        onSubmit={(e) =>
          void guard(e, async () => {
            await q.mutateAsync().catch(() => undefined);
          })
        }
      >
        <label>
          Research question
          <textarea
            placeholder="Which findings do the reports agree on?"
            rows={4}
            required
            maxLength={10000}
            readOnly={q.isPending}
            value={question}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <small>
          Only synthetic, non-sensitive prompts. Free quotas can delay answers.
        </small>
        <button
          className="primary self-start"
          disabled={!question.trim() || q.isPending}
        >
          <ScanSearch />
          Run research
        </button>
      </form>
      {q.isPending && <p role="status">Searching your library…</p>}
      <Problem error={q.error} />
      {q.data && (
        <article className="box stack">
          <p role="status">
            {reason[q.data.metadata.terminationReason]} · {q.data.confidence}{" "}
            confidence
          </p>
          <Answer content={q.data.answer} />
          <Evidence items={q.data.sources} />
        </article>
      )}
    </section>
  );
}
