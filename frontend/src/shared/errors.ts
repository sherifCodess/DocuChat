import { z } from "zod";
const descriptions: Record<number, string> = {
  400: "Check the entered values and try again.",
  401: "Check your email and password or sign in again.",
  403: "Your account does not have access to this action.",
  404: "This item is unavailable.",
  409: "This item has changed. Refresh before continuing.",
  413: "This request is too large. Try a smaller file or shorter text.",
  415: "Choose a supported file format.",
  422: "Check the reference and whether this action is allowed.",
  429: "Request limit reached. Please wait.",
  503: "Service temporarily unavailable. Try again later.",
};
const reasons: Record<string, string> = {
  AI_QUOTA: "AI quota reached. Processing may be delayed.",
  AI_UNAVAILABLE: "AI is currently unavailable.",
  QUOTA_UNAVAILABLE: "AI quota cannot be checked safely.",
  BUDGET_EXHAUSTED: "Monthly AI budget reached.",
  DEMO_ACCESS_REQUIRED:
    "Live AI is limited to approved synthetic demo accounts.",
  DEMO_CONSENT_REQUIRED: "Confirm the synthetic demo notice first.",
  QUEUE_UNAVAILABLE:
    "Document saved. Scheduling is unconfirmed. Check its status before uploading again.",
  UPLOAD_BUSY: "The upload queue is busy. Try later.",
  IDEMPOTENCY_CONFLICT: "Upload key already used. Check your library first.",
  DOCUMENT_CHANGED: "Evidence changed. Refresh the assignment.",
  REVIEW_CONFLICT: "This assignment is no longer active.",
  ORIGIN_DENIED: "This site is not an allowed API origin.",
};
export class Failure extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly retryAt = 0,
    readonly ref?: string,
    readonly savedId?: string,
  ) {
    super(message);
  }
}
const errorShape = z.object({
  error: z.object({ code: z.string(), details: z.unknown().optional() }),
});
export function failure(
  status: number,
  body: unknown,
  headers: Headers,
  write = false,
) {
  const payload = errorShape.safeParse(body).data?.error;
  const details = z
    .object({
      retryAfter: z.number().optional(),
      documentId: z.string().optional(),
    })
    .safeParse(payload?.details).data;
  const retry = headers.get("retry-after") ?? details?.retryAfter;
  const retryAt = retry
    ? isFinite(+retry)
      ? Date.now() + Number(retry) * 1000
      : Date.parse(String(retry))
    : 0;
  const ref = headers.get("x-correlation-id");
  const code = payload?.code ?? "";
  const known = Object.hasOwn(reasons, code) ? reasons[code] : undefined;
  const message =
    known ??
    descriptions[status] ??
    "The service could not complete this request.";
  return new Failure(
    message +
      (!known && write && status >= 500
        ? " The result is uncertain. Check before repeating."
        : ""),
    status,
    retryAt,
    ref && /^[\da-f-]{36}$/i.test(ref) ? ref : undefined,
    code === "QUEUE_UNAVAILABLE" ? details?.documentId : undefined,
  );
}
export function describe(error: unknown) {
  if (!(error instanceof Failure))
    return "Unexpected response. Refresh and check your changes before trying again.";
  return (
    error.message +
    (error.retryAt
      ? " Try after " + new Date(error.retryAt).toLocaleString() + "."
      : "") +
    (error.ref ? " Reference " + error.ref : "")
  );
}
type Diagnostic = {
  kind: "request" | "render" | "startup";
  ms?: number;
  status?: number;
  ref?: string;
};
const events: Diagnostic[] = [];
export function record(event: Diagnostic) {
  if (events.length >= 50) events.shift();
  events.push(event);
}
export function clearDiagnostics() {
  events.length = 0;
}
