# Client contract map

All product operations use /api/v1. Verify changes against src/app.ts, src/routes, src/validators, src/services and tests/integration in the backend. The Swagger smoke checks 26 operations, but route annotations alone cannot describe all payloads. For example auth token responses are bare, list pagination lives beside data and review details depend on assignment. Client parsers are explicit.

| Server routes | Frontend module under src | Behavior |
| --- | --- | --- |
| POST /auth/register, /auth/login | features/auth, shared/session | Register the synthetic account, then sign in. No credentials in persistent browser storage. |
| POST /auth/refresh, /auth/logout | shared/session | Rotate the pair atomically, coordinate concurrent reads, clear on expiry and logout. |
| GET /auth/permissions | shared/access | Current permission names, reviewer capability and AI access. Read only the authenticated account. |
| GET /documents | features/documents | Owner list, page and limit, title search, status, sortBy and sortOrder. |
| POST /documents, /documents/upload | features/documents/Upload and api | Text or one PDF, MD or TXT file. Accept 202, track the document ID. |
| GET /documents/{id}/processing-status | features/documents | Owner status, nullable progress, indexed flag and optional resumeAt. |
| GET /documents/{id}, DELETE /documents/{id} | features/documents | Extracted content, revision, administrative lookup by known ID and restricted soft deletion. No original file download. |
| GET and POST /conversations | features/conversations | Paged history. Create with first prompt and optional document binding. |
| GET and POST /conversations/{id}/messages | features/conversations | Chronological messages, complete responses, refusal, moderation and citations. Preserve bound context on server. |
| POST /agent/research | features/research | Only question. Show returned titles, answer, confidence and termination reason. |
| GET /memory, DELETE /memory/{id} | features/memory | Active memories and confirmed owner deletion. No edit or bulk operation. |
| GET /reviews, /reviews/metrics | features/reviews | Reviewer check, queue and aggregate rates. Metrics may lag by five minutes. |
| POST /reviews/claim, GET /reviews/{id} | features/reviews | Claim next, then fetch an assigned draft. No client-side release. |
| POST /reviews/{id}/decision | features/reviews | Approval with optional edit, rejection, private notes and conflict recovery. |
| GET /admin/roles | features/admin | Role and permission catalogue. |
| POST /admin/users/{userId}/roles, DELETE /admin/users/{userId}/roles/{roleName} | features/admin | Assign or revoke by verified user ID. Refresh role-dependent views. |

## Limits and discrepancies

- Tier remains separate. The workspace requests grants on entry, every minute, on focus, after role changes, on privileged navigation and after protected 403 responses. Gate review on reviewer and role administration on roles:manage. Separate documents:delete from users:manage. Each server action repeats authorization. A reload requires sign-in.
- History returns nullable documentId and documentTitle for the current accessible conversation-level binding. Message references cannot rebind a conversation. New document selection starts a new thread. Agent source titles are plain labels.
- docs/frontend-api.md lists resumeAt in status. src/services/document.service.ts omits it unless pending and delayed. The parser accepts the omission. The list omits indexed state. Use owner status before describing a document as indexed.
- Express JSON accepts at most 102400 serialized bytes. Upload longer UTF-8 text as TXT. Extraction is still limited to 300,000 code points, 300 PDF pages and 15,000,000 file bytes.
- The process hosts one document worker with concurrency one. Processing delays can outlast the client polling window.
- POST /mcp remains backend-mediated. No browser access to operational metrics, Bull Board, webhooks, model credentials, internal traces or arbitrary tool servers. Role-restricted review metrics are a different endpoint.
