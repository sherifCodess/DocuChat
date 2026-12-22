import { z } from "zod";
import { envelope } from "./evaluation";

const calendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
});
export function resetAt(now: number) {
  const today = calendar.format(now);
  let low = now, high = now + 26*3600000;
  while (high-low > 1) {
    const mid = Math.floor((high+low)/2);
    if (calendar.format(mid) === today) low = mid;
    else high = mid;
  }
  return high;
}

const timestamp = z.iso.datetime({offset:true}).refine(value =>
  /T\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
).transform(value => Date.parse(value)).pipe(z.int().positive());
const daily = z.record(z.enum(Object.keys(envelope) as (keyof typeof envelope)[]), z.int().nonnegative());
export type Evidence = {verifiedAt:number, prior?:z.infer<typeof daily>};

// Operator attestation only. The freeze starts after draining every key and
// reconciling uncertain work. A full quiet minute retires both rolling limits.
export function reconciliation(env:NodeJS.ProcessEnv): Evidence {
  const verifiedAt = timestamp.parse(env.GEMINI_RECONCILED_AT);
  const frozen = env.GEMINI_FROZEN_SINCE;
  const bounds = env.GEMINI_DAILY_UPPER_BOUNDS;
  if (env.GEMINI_RECONCILIATION === "verified-unused-exclusive-free-project" &&
      frozen === undefined && bounds === undefined) return {verifiedAt};
  if (env.GEMINI_RECONCILIATION !== "verified-frozen-exclusive-free-project")
    throw new Error("Reconciliation required");
  const since = timestamp.parse(frozen);
  if (verifiedAt - since < 60_000) throw new Error("Freeze incomplete");
  if (bounds === undefined) {
    if (resetAt(since) > verifiedAt) throw new Error("Unbounded prior usage");
    return {verifiedAt};
  }
  // Reject duplicate JSON fields, fractional values and exponent notation.
  if (bounds.length > 1024 || bounds.split(":").length !== Object.keys(envelope).length + 1 ||
      /:\s*(?!\d+\s*[,}])\S/.test(bounds)) throw new Error("Invalid daily bounds");
  return {verifiedAt,prior:daily.parse(JSON.parse(bounds))};
}
