# Capability registry scale implementation readiness

**Status:** Stage 0 repository audit plus Stage 1 additive schema foundation. Migration rehearsal is synthetic PGLite only; no live database inspection, data movement, application cutover, or deployment.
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

`migrations/0045_skill_forge_catalog_records.sql` adds separate shared-source and owner-scoped record tables, preserving each complete catalog record as JSONB while exposing stable lookup/facet columns and indexes. It adds no batch-checkpoint table yet: a checkpoint model depends on the exact future backfill operation and restart semantics, so it should be designed alongside that job rather than speculated into this schema slice. Both new tables have RLS enabled and no policies, so direct client access remains closed; application access must continue through authorized server-side paths. The migration does not copy or rewrite existing catalogs, histories, seed records, or owner snapshots. Current application readers/writers are unchanged and do not use these tables.

`node --test scripts/skill-forge-catalog-migration.test.mjs` applies the exact checked-in SQL to synthetic PGLite legacy tables, verifies new row tables start empty, existing shared/owner JSONB values are unchanged, complete owner records remain representable, two owners can retain the same skill ID without collision, facet indexes and RLS are present, and replay is a no-op. A focused Skill Forge regression also exercises existing owner-first merge semantics on synthetic legacy snapshots: a same-canonical-name shared record cannot override owner endpoint/permission/review/enabled/risk metadata, while provenance is combined and a disabled proposal remains disabled. This does not connect new row tables to runtime or establish hosted PostgreSQL performance, future RLS policy completeness, complete catalog parity, or migration safety under production load.

## Next implementation slices

1. Expand synthetic parity fixtures for duplicate canonical names across seed/global/owner, owner edits, rejected review state, MCP binding, disabled proposals, and distinct owners. Verify merge order, field preservation, and source/owner isolation without any live data.
2. Specify the bounded, idempotent backfill/checkpoint contract and deterministic seed reference, then rehearse it on synthetic data with interruption/restart and verify hashes/revisions before considering any real-data operation.
3. Implement a dual-read repository function and indexed exact-skill lookup first; keep routes on the old full-catalog path until read parity and ownership tests pass.
4. Then implement cursor-paged server listing and per-record/overlay writes; retain full-catalog compatibility behind an explicit transition and measure actual request-byte bounds.
5. Exercise row upserts under partial harvest, retry, stale lease, and concurrent owner edits using synthetic PGLite fixtures; rehearse PostgreSQL DDL separately. Do not run a production backfill or deployment without authorization.
