# DocuChat API

Express 5 and TypeScript backend with Prisma 7, PostgreSQL 16, pgvector, Redis and BullMQ. The API accepts JSON text, PDF, TXT and Markdown files. Generation and embedding adapters are unconfigured by default. Deterministic providers are confined to tests.

## Runtime and installation

Use Node.js 24.x for installation, development, testing and deployment. The project includes an `.nvmrc` and a runtime check for both the direct SQLite package and Prisma's nested native binding. Reinstall dependencies after changing Node major versions or platforms.

On Windows, if using a project-local Node 24 binary under `.runtime/node24`, prepend its directory to the current shell's PATH and run npm through that binary. This leaves the system installation unchanged.

```powershell
$env:Path = (Resolve-Path .runtime/node24).Path + ";" + $env:Path
$npmCli = Join-Path (Split-Path (Get-Command npm.cmd).Source) 'node_modules/npm/bin/npm-cli.js'
node --version
node $npmCli --version
```

For the commands below, use `node $npmCli` in place of `npm` if the Windows npm launcher uses a different bundled Node version. The clean install uses the prebuilt driver from the direct dependency and rebuilds the adapter's locked native dependency. Recheck the rebuild selector when upgrading the adapter.

```bash
npm ci --ignore-scripts
npm rebuild better-sqlite3@12.11.1 esbuild @prisma/engines
npm run check:runtime
```

## Application configuration

Copy the environment template for local development only. Keep actual secrets outside version control. Use different, randomly generated signing keys of at least 32 characters each. Token durations take a positive integer and one of `s`, `m`, `h` or `d`. Defaults are 15 minutes for access and seven days for refresh.

Follow [backend operations](docs/backend-operations.md) for authenticated Redis, ledger enrollment and the synthetic allowlist. Set the PostgreSQL database URL, Redis host and port, and the exact browser origin in `FRONTEND_URL`. The development origin defaults to `http://localhost:5173`. Production requires an explicit origin without a trailing slash and `NODE_ENV=production`. Use a protected Redis network. The application does not trust arbitrary forwarded IP headers. Confirm the actual proxy topology before enabling proxy trust.

Provision the database and bootstrap RBAC under separately authorized database procedures. The configured seed in `prisma/seed.ts` needs the admin credentials. Registration fails safely if the default role is absent. Generate Prisma Client after installing dependencies.

```bash
npx --no-install prisma generate
npm run dev
```

## Ingestion and AI

- Multipart limits default to 15,000,000 bytes (decimal MB), 300 PDF pages and 300,000 extracted Unicode code points. Keep the same limits on every worker. Allow room for multipart framing at the proxy. Each process admits two uploads and processes one document at a time. Verify peak memory on the target host before deployment.
- POST `/api/v1/documents/upload` with one multipart field named `file`. Use .txt (text/plain), .md (text/markdown or text/plain), or .pdf (application/pdf). Only UTF-8 text and extractable PDFs are supported. Markdown and code remain intact. No OCR. Staging bytes are private to PostgreSQL and removed at success, terminal failure or deletion.
- HTTP 202 returns a document and job identifier. Poll `/api/v1/documents/:id/processing-status`. A ready document with `indexed: false` has text and chunks, but no searchable embedding profile. Existing documents need controlled reindexing when an adapter is approved. A new revision must fence old work. Never mix embedding profiles.
- Chat returns HTTP 201 with userMessage and assistantMessage. With no provider, metadata.available is false and there are no citations. Research at POST `/api/v1/agent/research` returns 503 without agent and embedding routes. Both require document read permission. Read the [operating guide](docs/backend-operations.md) before enabling Gemini and the [client contract and privacy disclosure](docs/frontend-api.md) before sending demo data.
- Prompts are versioned in PostgreSQL. Activate a version or deterministic experiment through `activatePrompts`. The active set is cached for five minutes. Failed or interrupted model attempts conservatively hold their cost reservation until reconciliation. Monitor `ai_reserved` entries. Costs in chat and agent summaries are informational. Sum only ai_call entries for settled provider charges.
- Review `scripts/migration/rehearse.ts` and the synthetic migration test before authorizing a cutover. Pause writes, drain workers, take a consistent SQLite backup, prove restoration, and verify all 12 models on a disposable destination. Rehearsal always rolls back. Do not switch traffic until a separately authorized import passes checks. Retain the prior release and SQLite snapshot. Use separate queue and cache instances or namespaces during cutover. Before accepting writes, rollback can switch back to the original release. After new writes, stop and reconcile them before restoring.

## Build and startup

```bash
npm run typecheck
npm run build
npm start
```

Production starts `dist/server.js`. Keep the compiled routes with the artifact for Swagger discovery. Include the generated Prisma Client and matching native runtime dependencies. The API runs its own BullMQ worker with concurrency one. SIGINT and SIGTERM stop intake and recovery, wait for the worker and close connections. The shutdown deadline is 30 seconds.

## Isolated validation

Run one suite at a time. The disposable PostgreSQL role and database must both be named `docuchat_test` on 127.0.0.1 port 15432. The guard rejects other destinations and connection options. Test setup clears records in this database. The SQLite history in `prisma/migrations` is preserved for rehearsal and rollback. Prisma deploy uses only `prisma/migrations-postgresql`. Never run the test suite or migrations against existing application data.

```bash
docker run --rm -d --name docuchat-test -p 127.0.0.1:16379:6379 redis:7-alpine redis-server --appendonly yes --appendfsync always --maxmemory-policy noeviction
export POSTGRES_PASSWORD="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
docker run --rm -d --name docuchat-pg-test -p 127.0.0.1:15432:5432 -e POSTGRES_USER=docuchat_test -e POSTGRES_DB=docuchat_test -e POSTGRES_PASSWORD pgvector/pgvector:pg16
export DATABASE_URL="postgresql://docuchat_test:${POSTGRES_PASSWORD}@127.0.0.1:15432/docuchat_test" REDIS_HOST=127.0.0.1 REDIS_PORT=16379
# Wait for readiness before deploying the test schema.
docker exec docuchat-pg-test pg_isready -U docuchat_test
npx --no-install prisma generate
npx --no-install prisma migrate deploy
npm run check:runtime
npm run typecheck
npm run build
npm run test:coverage
npm run test:smoke
```

The compiled smoke test runs after the test suite has initialized RBAC in the disposable test database. It uses an ephemeral loopback port, temporary signing material and isolated Redis keys. It checks the Swagger specification and assets, authenticated queue dashboard, metrics, an actual document upload, worker completion and shutdown. Stop only your dedicated test container when done.

## Operations

- `GET /health` preserves the existing response. `GET /health/live` reports uptime. `GET /health/ready` checks PostgreSQL and Redis and returns 503 if a probe fails.
- Set `NODE_ENV` explicitly. Outside tests both metrics and Bull Board require a bearer token with `roles:manage`, including dashboard assets and API requests. Set `BACKEND_URL` to the exact API origin for browser requests from Swagger or the dashboard. Host and forwarded headers never authorize an origin.
- Send a stable `Idempotency-Key` (1–128 letters, digits, dots, underscores or dashes) with an upload. Retry the same payload with that key after a lost response. A conflicting payload or deleted upload returns 409. After `QUEUE_UNAVAILABLE` use the returned document ID to poll status. Recovery scans interrupted records every 30 seconds without restarting active or exhausted jobs.
- Use the response's `X-Correlation-Id` to follow an upload into the worker. Request IDs are excluded from metric labels.
- A successful submission returns 202 with a job ID equal to the document ID. An unconfirmed enqueue returns 503 with `QUEUE_UNAVAILABLE` and a document ID. Poll that ID before resubmitting. The recovery scan checks pending documents older than 30 seconds at startup and every 30 seconds. Retries preserve one set of chunks.
- Only metadata is cached for document detail. Each read checks active ownership against PostgreSQL. Role changes invalidate permission entries immediately. Cache hits recheck current assignments.
- Redis-backed quotas use rolling windows. Login and registration share 10 requests per IP per 15 minutes. Refresh allows 60 per IP per 15 minutes. Logout allows 10 per minute per signed session, with a separate IP budget for invalid submissions. A bounded local fallback permits valid logout during a Redis outage.
- General API quotas are 100, 500 and 2,000 per 15 minutes for free, pro and enterprise. Upload quotas are 5, 50 and 500 per hour. Chat quotas are 10, 30 and 100 per minute. Specific limits stack with general limits. Respect `Retry-After` on 429 or 503.

## API

- Health check: `GET /health`
- Interactive docs (Swagger UI): `/api-docs`
- Raw OpenAPI spec: `/api-docs.json`
- Webhook receiver: `POST /webhooks/example` (HMAC SHA-256 signature in the `X-Webhook-Signature` header; no login, not versioned)
- Queue dashboard (Bull Board): `/admin/queues` (requires `roles:manage` outside tests)

The versioned operations below use `/api/v1`. Protected routes require `Authorization: Bearer <accessToken>`.

| Method | Path                          | Description                                     |
| ------ | ----------------------------- | ----------------------------------------------- |
| POST   | `/auth/register`              | Create an account                               |
| POST   | `/auth/login`                 | Get access and refresh tokens                   |
| POST   | `/auth/refresh`               | Rotate the refresh token                        |
| POST   | `/auth/logout`                | Revoke a refresh token                          |
| GET    | `/documents`                  | List your documents (`page`, `limit`, `status`) |
| POST   | `/documents`                  | Create a document                               |
| GET    | `/documents/:id`              | Get a document                                  |
| DELETE | `/documents/:id`              | Delete a document (soft delete)                 |
| GET    | `/documents/:id/processing-status` | Get processing progress (owner only) |
| GET    | `/admin/roles` | List roles and permissions |
| POST   | `/admin/users/:userId/roles` | Assign a role |
| DELETE | `/admin/users/:userId/roles/:roleName` | Revoke a role |
| GET    | `/conversations`              | List your conversations                         |
| POST   | `/conversations`              | Start a conversation                            |
| GET    | `/conversations/:id/messages` | Get messages                                    |
| POST   | `/conversations/:id/messages` | Send a message                                  |

Responses use `{ success, data }` for success and `{ success: false, error: { code, message } }` for errors. The auth token endpoints return tokens at the top level.

## Notes

- `.env`, `.env.test` and the `*.db` files are never committed.
- IDs are `cuid()` by default. Endpoints also accept legacy UUIDs.
