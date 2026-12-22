# Backend operations for the synthetic portfolio demo

## Server and worker configuration

Use Node 24 and the existing PostgreSQL migration history. Set exact HTTPS origins in production. Inject database, JWT, Redis and AI secrets at runtime. Never add them to Git or Vite. Use the root .env.example as a field list. The production server starts the API, worker and maintenance in one process. Each document worker runs one job at a time. Capacity increases require measured resource headroom. Multipart uploads retain the 15,000,000-byte limit, 300 PDF pages and 300,000 Unicode code points. JSON remains capped at 100 KiB including framing and escapes.

Configure REDIS_HOST and REDIS_PORT. Off loopback, require REDIS_TLS=true and REDIS_PASSWORD, plus REDIS_USERNAME when the ACL requires it. Use DNS matching a trusted certificate. Do not publish Redis ports. src/lib/redis.ts centralizes TLS 1.2+, certificate verification, three-second connect timeout, bounded command timeouts for the cache and producer, and reconnecting blocking workers. Verify Lua, blocking commands, scheduler behavior, ACL permissions and failover on the chosen endpoint. Cache and queue connectivity do not certify ledger safety.

## Gemini activation and limits

The [acceptance and enrollment procedure](../frontend/docs/live-preflight.md) governs all live use. Keep live AI disabled until every gate passes. A fresh marker is never created at startup. Verify the separate persistent quota service and guard the same deployment identity across processes and workers. The live readiness probe includes storage and identity checks. Every dispatch also verifies continuity. Stop on anomalies, reconcile before recovery and retain external evidence across restore.

| Model | Task | Maximum RPM / TPM / RPD | Owner display |
| --- | --- | --- | --- |
| gemini-3.5-flash-lite | RAG, summary, memory | 12 / 200000 / 400 | 15 / 250000 / 500 |
| gemini-3.8-flash | Research | 4 / 200000 / 16 | 5 / 250000 / 20 |
| gemini-3.1-flash-lite | Fallback | 12 / 200000 / 400 | 15 / 250000 / 500 |
| gemini-embedding-001 | 1536-dimensional retrieval | 80 / 24000 / 800 | 100 / 30000 / 1000 |

Google documents [project quotas and midnight Pacific resets](https://aistudio.google.com/docs/rate-limits). The application uses a rolling minute, Redis time, and America/Los_Angeles calendar days. Each attempt consumes a reservation even when delivery is uncertain. Each embedding input counts individually. No verified discount for multi-input requests is assumed. Upper bounds use serialized UTF-8 bytes plus a margin and output allowance. Embedding usage without a token count is an estimate. The seven-day cache separates user, profile, task and input. A file requiring more distinct vectors than the remaining daily allowance can take multiple days to index, especially if queries compete for the same quota. A delayed job retains its source and completed vectors. The worker resumes the same revision. Terminal failure, successful extraction and indexing, or deletion release staged bytes.

## Review and memory

Review candidates are held privately below HITL_CONFIDENCE_THRESHOLD (default 0.6). Missing evidence produces a refusal. The seed includes admin. The role check also supports an existing moderator role. No privileges are silently assigned. A five-minute scheduler escalates imminent deadlines to urgent and overdue assignments to the queue. The guide's automatic delivery example conflicts with the release restriction. Overdue drafts remain private until an authorized decision. Review records retain the draft and feedback. The public message never contains an unapproved draft.

The latest six messages and a rolling summary supplement owner-scoped semantic memories. Extraction is a background job over eligible user statements. Preferences expire after 90 days, patterns after 30. Facts and corrections have no default expiry. Daily cleanup runs at 03:00 UTC and enforces a cap of 200 per user. Memory deletion does not erase messages or summaries.

The Week 4 Model Control Plane governs prompts, budgets, execution and audit metadata. The Week 5 Model Context Protocol uses authenticated POST /mcp for search_documents, list_documents, document content and chunk resources, research-query and document-comparison. Outbound connections default to none. MCP_SERVERS accepts an array of objects with name, HTTPS url and tools. Only allow explicitly authorized read-only endpoints. External tool arguments can contain model-selected data. Do not configure unrelated endpoints. The server never forwards a user's bearer token to a client tool.

## Offline data preservation

The 15 historical SQLite migrations remain separate from the four PostgreSQL migrations. Never point the test suite at application data. The synthetic rehearsal creates an isolated schema in the disposable database and rolls back the DDL and data. It checks SQLite integrity, foreign keys, whitelisted columns, per-key value digests, totals and the vector index plan.

**Existing data requires separate authorization.** Before any real copy, stop writes, drain jobs, retain the SQLite release and create a restore-tested protected backup. Prepare a new empty PostgreSQL destination with pgvector and the PostgreSQL migrations only. Do not seed or start workers first. Keep the destination isolated from the old queues and caches.

The offline CLI uses a separately supplied CUTOVER_DATABASE_URL and requires its exact database name as confirmation. With approval only, invoke `node --import tsx scripts/migration/cutover.ts --copy-approved <database-name> <sqlite-path> <new-backup-path>`. Protect backups as credentials. The tool checks for an empty destination, locks tables, snapshots with SQLite backup, reads the snapshot read-only and reconciles all 12 models inside one serializable transaction. Disconnect before commit rolls the transaction back. Inspect counts and role assignments and retest authentication, document reads and conversations before routing traffic. Preserve accounts without automatically adding memberships.

Reindex only documents explicitly approved as synthetic. Use the same tool with `--reindex-approved-synthetic <database-name> <document-id> <owner-id>`. It advances one ready, unindexed revision for pending recovery. Never batch-classify legacy data as safe for a free provider. Before traffic writes, rollback consists of returning to the prior application and unmodified SQLite source. After new writes, freeze traffic and reconcile new records separately before switching back. Do not blindly restore a stale backup.
