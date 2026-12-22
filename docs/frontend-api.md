# DocuChat portfolio demo client contract

Use /api/v1 as the base and send JSON unless uploading. Send Authorization with Bearer and the access token on protected routes. Use the configured frontend origin. Dates are ISO UTC. IDs are opaque CUIDs or UUIDs. The OpenAPI document is /api-docs.json. Render all document, model, memory and reviewer text as escaped text or sanitized Markdown without raw HTML. Never place a provider key in Vite or browser state.

## Disclosure before sending data

> This portfolio demo accepts synthetic, non-sensitive examples only. Do not submit personal, confidential or proprietary information, credentials or real work documents. AI features send prompts, retrieved text, document titles, chat history, summaries and preferences to Google’s unpaid Gemini Developer API. Google may use inputs and outputs to improve products and human reviewers may read them. Authorized DocuChat reviewers can see flagged questions and proposed answers. The application stores uploads, conversations, feedback and derived memories. Removing a memory does not erase chat history or previously submitted data. Answers can be wrong. Check citations.

Confirm eligible geography, age and intended use under the [Gemini API terms](https://aistudio.google.com/docs/terms) before distribution. Require acknowledgment and server allowlisting. A restricted account gets 403 DEMO_ACCESS_REQUIRED on inference. Registration never grants live use. Send X-DocuChat-Demo with value synthetic on eligible uploads and all conversation, agent and MCP POSTs. Without the header the live backend rejects the latter POSTs with 403 DEMO_CONSENT_REQUIRED. Unmarked documents stay local and are not indexed by Gemini. The header is a user attestation. It cannot detect private text. Keep external MCP servers disabled for the demo.

## Requests and responses

Successes wrap the payload as {success:true,data} unless specified. Lists with pagination include meta {page,limit,total}. Errors normally use {success:false,error:{code,message,details?}}. Show X-Correlation-Id with support requests. Exclude bodies, tokens, headers and document text from analytics.

| Method and path | Inputs | Result and UI rule |
| --- | --- | --- |
| GET /auth/permissions | bearer, no user parameter | Current {permissions: string[], reviewer: boolean, aiAccess: offline / restricted / enabled}. No-store. Reviewer capability requires admin or moderator. Account tier is independent. |
| POST /auth/register | email, password 8–128 chars with uppercase and digit | 201 user {id,email,tier}. Then log in. |
| POST /auth/login | email, password | Bare {accessToken,refreshToken,user}. Hold tokens in memory. |
| POST /auth/refresh | refreshToken | Bare replacement pair. Use a single in-flight refresh per session. Replace both tokens atomically. |
| POST /auth/logout | refreshToken | Bare message. Clear local state, private queries and pending requests even on failure. |
| GET /documents | page from 1, limit 1–100 default 20, status, search up to 200, sortBy createdAt/title/chunkCount, sortOrder asc/desc | List with id, title, filename, status, chunkCount, createdAt, updatedAt. |
| POST /documents | title 1–500 and content | 100 KiB serialized UTF-8 JSON maximum. Use TXT for larger text. 202 {document,jobId}. Use the same idempotency policy as multipart. |
| POST /documents/upload | FormData with exactly one file field named file | 202 {document,jobId}. Let the browser set the boundary. Accept UTF-8 .txt text/plain, .md text/markdown or text/plain, and extractable .pdf application/pdf. No OCR. |
| GET /documents/{id}/processing-status | Owner only | {status,progress,indexed,error,resumeAt}. Progress may be null or restart on retry. For pending with resumeAt wait until that time. Poll processing with backoff. Ready with indexed false is locally readable. Only indexed documents support semantic answers. Failed is terminal. |
| GET /documents/{id} | documents:read and resource authorization | Document with content. Keep ETags private per account and reuse prior data on 304. |
| DELETE /documents/{id} | documents:delete | {id}. Soft deletion. Stop polling and evict dependent client data. |
| GET /conversations | page, limit | List with messageCount, lastMessage, documentId and documentTitle. Both association fields are null when unbound, deleted, foreign or inaccessible. Keep message references separate. |
| POST /conversations | optional title up to 200, optional documentId | 201 conversation. A bound conversation cannot switch documents. |
| GET /conversations/{id}/messages | owner | Chronological messages. Inspect metadata.citations, metadata.reviewStatus and humanReviewed. |
| POST /conversations/{id}/messages | content 1–10000 and optional documentId | 201 {userMessage,assistantMessage}. Immediate response also includes assistantMessage.citations. Avoid automatic replay. |
| POST /agent/research | question 1–10000 | {answer,sources,confidence,metadata}. Sources are titles. Check metadata.terminationReason for completed, iteration_limit, timeout, cost_limit or error. |
| GET /memory | conversations:read | Active owner memories with id, type, content, importance, createdAt, expiresAt. |
| DELETE /memory/{id} | owner | {id}. Foreign and absent IDs both return 404. |
| GET /reviews | admin or moderator | Up to 100 pending, escalated or personally assigned records in priority/FIFO order. No drafts in the list. |
| POST /reviews/claim | no body | Full assignment or null. Prevent double clicks. |
| GET /reviews/{id} | assigned reviewer only | Private question, generatedAnswer, sources, confidence, priority, slaDeadline. Keep out of persistent browser storage. |
| POST /reviews/{id}/decision | decision APPROVED or REJECTED, optional editedAnswer 1–10000 on approval, reviewerNotes up to 2000 | {id,status}. Refresh on 409. Notes stay private. |
| GET /reviews/metrics | reviewer | pending, reviewing, escalated, approved, rejected, turnaroundSeconds, approvalRate, editRate, slaCompliance. Five-minute cache. |
| GET /admin/roles | roles:manage | Role and permission catalogue. |
| POST /admin/users/{userId}/roles | roleName | Message. Refresh role-dependent UI. |
| DELETE /admin/users/{userId}/roles/{roleName} | path values | Message. Handle forbidden and conflict responses. |

Citations reference [Source n] by index and carry documentId, documentTitle, chunkId, zero-based chunkIndex, revision, score, tokenCount, nullable page, startChar and endChar. Offsets refer to extracted UTF-16 text. Fetch authorized document details and check revision before highlighting. A refusal has no citations. With no provider metadata.available is false. For PENDING show the placeholder, poll history with bounded backoff and replace the same assistant message by ID after APPROVED or REJECTED.

Use a fresh Idempotency-Key per logical upload, 1–128 letters, digits, dot, underscore or dash. Reuse only for identical payloads. Limit files to 15,000,000 bytes, 300 PDF pages and 300,000 Unicode code points. Check bytes before upload. Page and text validation may fail asynchronously. A 503 QUEUE_UNAVAILABLE may include a saved document ID in details. Poll before resubmitting. A 503 UPLOAD_BUSY means wait. A 409 IDEMPOTENCY_CONFLICT requires reconciling the prior upload.

On 401 refresh once except on authentication routes. On 403 stop retries. Treat 404 as unavailable, 400 and 422 as input or reference errors, 413 as too large and 415 as unsupported. For 429 or 503 honor Retry-After seconds and RateLimit headers. AI_QUOTA includes details.retryAfter. QUOTA_UNAVAILABLE fails closed. BUDGET_EXHAUSTED is monthly. Never implement paid fallback. Browser cancellation cannot guarantee cancellation of already accepted work.

POST /mcp is a separate stateless authenticated JSON-RPC endpoint at the origin root. Send Accept application/json, text/event-stream. Swagger, metrics and the queue dashboard are operational interfaces. Do not embed credentials in their URLs.

## React integration checklist

1. Configure Vite, React, strict TypeScript and Tailwind. Set public API origin, error decoding, correlation handling and the synthetic-data notice.
2. Add authentication, coordinated refresh, logout and permission-aware navigation. Purge account state on sign-out.
3. Implement documents, idempotent upload, polling, failure recovery and a reader with citation offsets.
4. Add conversations, refusal and review states, citations, research and quota UI.
5. Add memory controls, review assignments, decisions, metrics and authorized role operations.
6. Validate mobile and keyboard flows, token expiry, account switches, cache isolation, duplicate upload, delayed indexing and end-to-end synthetic journeys.
