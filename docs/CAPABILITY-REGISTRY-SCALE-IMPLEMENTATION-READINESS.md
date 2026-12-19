# Capability registry scale implementation readiness

**Status:** Stage 0 repository audit, Stage 1 additive schema foundation, and a synthetic-only Stage 2 checkpoint/restart rehearsal. No production/live database inspection, data movement, application cutover, or deployment.
**Related design:** `docs/CAPABILITY-REGISTRY-SCALE-DESIGN.md`. This report records the evidence that should shape an additive implementation.

## Confirmed SQL and migration support

- `src/lib/db.ts` selects a PostgreSQL backend when `DATABASE_URL` or `POSTGRES_URL` is configured; the production/client driver is `pg` (node-postgres, documented as Neon pooled endpoint). When no URL is present, the application uses local PGLite (Postgres compiled to WASM).
- The shared `Sql` interface provides parameterized `.query()`, optional `transaction`, optional `exec`, and a backend marker (`postgres`/`pglite`). Both implementations use the same `migrations/*.sql` schema source. PGLite applies top-level migrations automatically; hosted Postgres migration is a separate release step through the migration scripts.
- `scripts/migration-plan.mjs` inventories only top-level migration files for application schema. `migrations/auth/` is an opt-in schema path and is not part of ordinary top-level migration discovery.
- No database connection string, deployed DB engine/version, production row count, or production catalog data was inspected. PGLite and Postgres share the intended SQL contract, but migration rehearsal is required for both syntax and transaction behavior before a cutover. No extension such as `pg_trgm` is assumed.

## Existing storage and write semantics

- Migration `0044_skill_forge.sql` stores each persisted owner catalog as one `catalog jsonb` document with an owner `revision`; each full owner revision is copied into `mind_skill_forge_catalog_history`.
- The shared harvested catalog is one `catalog jsonb` value in the singleton `mind_skill_forge_harvest_state` row; each full harvest revision is copied to `mind_skill_forge_harvest_history`.
- A not-yet-persisted owner reads the bundled seed, then `readSkillForgeCatalog` merges owner data before shared harvest data. `dedupeSkillRecords` merges by canonicalized name; the left-most record owns canonical metadata, while source URLs and secondary categories are accumulated. The result is sorted by ID after merging.
- `saveSkillForgeCatalog` accepts a whole-catalog payload. It reads the current merged catalog before the transaction, applies `safeOwnerEdits`, then inside one transaction initializes an owner row if absent, performs a revision-guarded update, and writes a full history snapshot. The revision predicate is the conflict fence and must remain atomic with history.
- Scheduled harvest claims the singleton state row `FOR UPDATE`, checks due time and expiring lease, harvests outside the claim transaction, then commits only if both revision and lease token still match. Harvest history is written in the same commit transaction. This must stay intact if harvested records are materialized into rows.

## Consumer inventory and coupling

| Consumer | Current behavior | Required compatibility during scale work |
|---|---|---|
| `GET /api/mind/skills?view=forge` | Reads/merges full catalogs, plus grants, recent events and approvals; returns all skills. | Preserve owner isolation and review/permission state. Paginated discovery should not silently omit the separate grant/event/approval envelopes. |
| Forge panel (`src/components/mind/skill-forge-panel.tsx`) | Filters, searches and counts the entire catalog in browser memory; edits are submitted as full-catalog PUTs. | Move list filtering/search server-side before claiming large-catalog support; retain a compatibility transition while mutations become per-record/overlay updates. |
| Forge PUT / `saveSkillForgeCatalog` | Replaces the full owner catalog under optimistic revision and saves a full-history snapshot. | Keep stale-revision conflict and endpoint/permission/credential protections; do not make partial owner writes silently overwrite concurrent edits. |
| `bind_forge_mcp` route action | Reads the full owner/global merged catalog, validates exact current enabled owner MCP tool, then saves a full catalog with one allowed endpoint binding. | MCP registry remains the authority; catalog rows must not authorize bindings. |
| `setSkillForgeScope`, approvals and broker | Resolve skill from the merged catalog; grants/approvals/events are already separate owner-scoped tables. | Keep owner filter in every query, exact current skill status checks and one-use approval transaction semantics. |
| `invoke_forge_skill` route | Broker's `loadSkill` reads full merged catalog then finds one ID; adapter invocation stays behind broker/MCP or managed-browser code. | Add an indexed owner-first record lookup; no catalog row may bypass broker, halt, grant, approval or executor checks. |
| Model routing (`skills/model-routing.server.ts`) | Reads the full merged catalog to find one enabled/accepted skill and validates current free-model data separately. | Use exact indexed lookup without changing free-only/no-tools dispatch or owner scope. |
| Scheduled harvest (`runScheduledSkillForgeHarvest`) | Reads/writes the whole shared catalog and writes full snapshots under lease/revision fence. | Stage to row upserts without weakening lease-token fencing, independent source failures, retry, or truthful run history. |

## Migration implications

1. Existing owner documents are not clean overlays. They can contain a snapshot of the seed and shared harvested records plus owner edits. The current writer preserves the owner-first canonical record when names collide. Historical source-vs-overlay intent cannot always be reconstructed from a current owner JSONB document alone.
2. The safest lossless initial row model is to preserve the full record JSONB separately by origin scope (shared source rows vs owner rows) and apply the existing owner-first merge policy in the read contract. Do not infer that an owner copy is a pure overlay or discard fields merely because a same-name shared record currently exists.
3. The bundled 20-record seed is source code, not a production DB row. A backfill needs a deterministic seed import/reference path and idempotency key; it must not turn a future seed upgrade into destructive replacement of owner-reviewed data.
4. Keep JSONB source rows and full history readable through additive schema, bounded backfill and parity checks. A schema-only migration is not itself a scalability win; follow with tested repository methods, indexed lookup/page queries, and UI/API transition.
5. Candidate lookup indexes should begin with keys needed by actual read paths (origin/scope, owner ID, stable skill ID, canonical name, category/status) and be validated with Postgres and PGLite migration/query tests. Search index choice requires backend verification; no extension is assumed.

## Stage 1: additive row-schema foundation

`migrations/0045_skill_forge_catalog_records.sql` adds separate shared-source and owner-scoped record tables, preserving each complete catalog record as JSONB while exposing stable lookup/facet columns and indexes. `migrations/0046_skill_forge_catalog_backfill_checkpoint.sql` adds a source-scoped checkpoint keyed by shared/owner scope plus source ID, recording the source revision and canonical SHA-256, stable last skill ID, processed count, status, and completion timestamp; it also records source revision on staged rows. Both migrations are additive. Both record tables and the checkpoint have RLS enabled without policies, so direct client access remains closed; application access must continue through authorized server-side paths. The migrations do not copy or rewrite existing catalogs, histories, seed records, or owner snapshots. Current application readers/writers are unchanged and do not use these tables.

`node --test scripts/skill-forge-catalog-migration.test.mjs` applies the exact 0045 SQL to synthetic PGlite legacy tables, verifies new row tables start empty, existing shared/owner JSONB values are unchanged, complete owner records remain representable, two owners can retain the same skill ID without collision, facet indexes and RLS are present, and replay is a no-op. Its history fixture applies exact 0045/0046 SQL to pre-existing owner/global revisions and history snapshots and verifies those values remain unchanged while row/checkpoint tables stay empty. A focused Skill Forge regression exercises the seed-then-global and owner-then-global source orders; a same-canonical-name shared record cannot override owner endpoint/permission/review/enabled/risk metadata, provenance is combined, and a disabled proposal remains disabled.

`node --test scripts/skill-forge-catalog-backfill.test.mjs` applies exact migrations 0045/0046 to synthetic PGLite legacy tables and rehearses a test-only bounded import contract: source rows are read from the legacy JSONB authority, sorted by stable ID, copied as full record JSONB, and committed with the cursor/hash/revision checkpoint in one transaction. It simulates a process restart between batches, verifies reconciliation hash/count before completion, preserves shared/owner ID isolation, rolls interrupted batches back atomically, and refuses stale resumption. It also models explicit owner and shared generation restarts after JSONB advances: partial replacements remain hidden, removed rows in each scope are deleted only in the transaction that reconciles the full new snapshot and completes the checkpoint, and the final visible rows match their respective snapshots. This remains a test fixture, not an operational backfill command; no runtime reader/writer, live DB access, or seed-source import exists. The completion-gated read contract hides running and stale generations. A production runner would additionally require source-row locking or a commit-time revision fence for concurrent source edits, plus explicit seed-version semantics.

These tests do not establish hosted PostgreSQL behavior/performance, complete legacy parity, future RLS policy completeness, or migration safety under production load. Row tables and checkpoints remain unused by runtime; legacy JSONB and history remain authoritative.

## Next implementation slices

1. Extend synthetic parity fixtures for owner edit/review and history/revision variants, partial harvest, and source failure. Seed/global/owner precedence, owner isolation, legacy revision/history preservation, checkpoint restart, visibility gating, and removed-record cleanup now have focused fixtures.
2. Review checkpoint semantics against PostgreSQL transaction/locking behavior and define deterministic seed reference/versioning. Any real-data runner requires a separately reviewed plan and owner authorization.
3. Before runtime row reads/writes, add parity for source failure and remaining owner edit/review/history variants; only then consider an indexed exact-skill repository lookup while routes remain on legacy full-catalog reads.
4. Later consider cursor-paged server listing/per-record writes; retain full-catalog compatibility behind explicit transition and measure actual request-byte bounds.
5. Exercise row upserts under partial harvest, retry, stale lease, and concurrent owner edits using synthetic fixtures; rehearse PostgreSQL DDL separately. No production backfill, deployment, or merge is authorized.
