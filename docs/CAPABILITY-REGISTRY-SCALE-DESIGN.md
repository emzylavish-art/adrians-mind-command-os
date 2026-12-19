# Skill Forge catalog scaling design

**Status:** design proposal grounded in the current repository; not implemented, migrated, or production-verified.
**Scope:** Skill Forge metadata and catalog read/write only. The MCP registry remains the connection/execution registry; Account 3 retains adapter and orchestration implementation ownership.

## Why a storage/API redesign is needed

The current parser no longer imposes a fixed record-count limit, but that alone does not make the catalog scalable:

- `mind_skill_forge_catalog` stores one full owner catalog JSONB document.
- `mind_skill_forge_harvest_state` stores one full shared harvested catalog JSONB document.
- `mind_skill_forge_catalog_history` and `mind_skill_forge_harvest_history` preserve full catalog snapshots.
- The Forge GET merges and returns full arrays; the client filters/counts/searches in memory; a save replaces the full owner catalog.
- Owner writes currently serialize catalog state and a history snapshot in one transaction. This concurrency guarantee must not be weakened during conversion.
- The route's JSON request body is bounded (currently 1 MB); directory responses/rows are bounded as per-source ingestion safety controls. Those are payload/batch limits, not product-level record-count caps.

The current seed is 20 records and current storage volume was not queried. No large-catalog scale benchmark has run.

## Goals

1. Catalog growth must not require a predetermined maximum number of records.
2. Listing a page/search result should read only matching rows, not deserialize the entire catalog.
3. Shared discovered metadata should be stored once; owner preferences/approvals must remain owner-isolated.
4. An owner may edit only fields the current safety contract allows. Registry data must never grant permission or invent a callable adapter.
5. Harvests and owner edits need stable revisions, provenance, recoverable checkpoints, and non-destructive migration.
6. Existing JSONB rows remain readable until backfill and cutover are verified.
7. Storage, query time, request size, worker time, rate limits, and concurrency remain explicit operational constraints—not catalog-size promises.

## Proposed logical model

This is a target model, subject to validating migration and query support against the actual SQL backends.

### Shared catalog entries

A normalized row per globally shared discovered/seed capability, keyed by stable `skill_id`, with:

- the validated capability record (JSONB may remain for forward-compatible metadata, but important filter/search fields must be indexed columns);
- canonical name and identity key, primary category, health, review state, platform/source, endpoint kind, and lifecycle status in indexed/queryable form;
- source provenance references, original source IDs, timestamps and evidence kept separately from the user-facing description;
- record revision and updated timestamp.

The seed can be represented as a controlled source/baseline. A future migration must preserve the existing seed and not silently replace source-verified records.

### Owner records and overlays

Owner-specific state must be separate from globally shared source facts:

- owner-created link-only proposals are owner rows with the existing disabled/pending/unverified/no-credential requirements;
- owner edits to a shared entry are a typed overlay limited to existing owner-editable fields (display copy, category, enable/review choices, model preference and an exact validated MCP binding);
- endpoints, risk, required permissions, credential names, pricing, health, and verification evidence remain controlled by a trusted source/adapter and are not editable through the overlay;
- rejecting a discovered record is a durable owner decision, not a deletion of shared source data and not an approval that can be overwritten by the next harvest;
- grants and exact-action approvals remain in the existing dedicated tables and are never inferred from overlay or catalog content.

Stable IDs and an explicit relation between a skill and tools/adapters will be added only through a reviewed contract; do not collapse providers, skills, tools, adapters, executors or workflows into one record.

### History and ingestion

- Store append-only record-change events or bounded field-level diffs, including before/after values for changed metadata, actor/source, import batch, verification evidence and timestamp.
- Preserve `mind_skill_forge_catalog_history` and `mind_skill_forge_harvest_history` during migration. Do not drop history or assume it is safe to compact until compatibility is proven.
- Use an import-batch row with source outcomes, a stable checkpoint, and lease ownership; apply idempotent upserts in bounded transactions and resume from committed checkpoints.
- One source failing must not roll back other successful sources. The current scheduler lease/retry/fencing remains the job-level coordination layer.

## Query and pagination contract

A future server-side list function should accept typed, validated options such as:

- opaque cursor and a configurable operational page size;
- text query;
- primary/secondary category;
- lifecycle/review/health/execution status;
- source/platform and endpoint kind;
- enabled/approval state only where the owner is authorized to see it.

It should return only the requested page, `nextCursor`, matching count only when it is efficient/needed, catalog revision, and a query-independent status envelope. Keep cursor stable across pages by ordering on normalized name and stable ID, with revision/snapshot behavior explicitly defined. Avoid offset pagination for deep scans.

A possible Postgres implementation is a generated/search-vector or expression GIN index plus btree indexes for owner, category, status and canonical ID. Verify SQL version, migration compatibility, extension availability, and query plan before selecting a specific index. Do not assume `pg_trgm` or an extension is installed. If the supported runtime has multiple DB engines, add equivalent tested queries or explicitly constrain the feature to the supported production backend.

## Migration and compatibility sequence

### Stage 0 — contract and data audit

- Inventory every catalog consumer: API GET/PUT/POST actions, broker lookups, model routing, harvesting, panel review, event history and any workers.
- Test whether owner catalog values are always produced by the current safe writer; do not assume. Produce a conflict report for same IDs, canonical-name collisions, malformed rows, seed/global overlaps and legacy catalog revisions.
- Identify actual SQL drivers, transaction guarantees, migration runner behavior, row-level security assumptions, current configured DB type and supported version. No production DB values or secrets are needed in the report.

### Stage 1 — additive schema

- Add normalized shared and owner tables, indexes and migration/backfill checkpoints without removing or changing reads from existing JSONB tables.
- Apply the migration in local PGlite/Postgres rehearsal and the repository's migration tests.
- Add idempotency and owner-isolation tests before runtime cutover.

### Stage 2 — resumable backfill and dual-read verification

- Backfill in bounded batches ordered by owner/source/ID; write a checkpoint only after a batch commits.
- Preserve records and history exactly. Build a reconciliation report with counts, duplicate/collision rows, per-record hash comparisons, owner-data preservation and a resumable failure path.
- During verification, compare normalized query results against the legacy JSONB result for the same owner and revision. Do not delete or rewrite the source JSONB records.
- If production backfill is ever proposed, require owner approval and a separately reviewed operational plan; do not run it during ordinary development or without authorization.

### Stage 3 — dual-write and paginated reads

- Introduce server repository methods for read-page, owner overlay, create proposal, update metadata, bind a validated tool, and harvest upsert. Avoid full-catalog replacement in new API actions.
- Keep legacy whole-catalog PUT behind compatibility code while clients transition; reject stale revisions and ensure multi-record edits are transactional or explicitly per-item.
- Add server-side page/search UI and preserve accurate counts; never load the full catalog into browser memory by default.
- Compare both storage paths under race, interrupted write, retry, owner change and migration rollback scenarios.

### Stage 4 — cutover and retention review

- Cut over only after reconciliation is clean and hosted migration rehearsal passes.
- Keep a rollback-compatible read path through an agreed period; retain old JSONB and history until explicit owner-approved cleanup.
- Separately decide whether snapshot history can be archived/compacted. No destructive cleanup is included in the initial migration.

## Limits and performance claims

- Per-request byte bounds, per-source response byte bounds, rate limits, batch sizes, worker timeouts, and connection budgets are legitimate operational limits when measured, documented, and placed at their infrastructure boundaries.
- Do not use record-count limits as a substitute for request security or database capacity controls.
- Current behavior does not validate 1,000/10,000/100,000/1,000,000-row database search, pagination, memory, or ingestion performance. The 10,001-record regression proves only that the typed in-memory validator accepts a synthetic array above the former cap.
- Add synthetic scale fixtures and report exact size, payload, DB backend, hardware/runtime, query plan, latency, and memory. Do not report synthetic rows as real capabilities.

## Security and compatibility invariants

- User-provided names, descriptions, source URLs and manifests remain untrusted catalog metadata.
- A catalog row cannot authorize an adapter, permission scope, credential, model provider, or paid call.
- Owner filters apply to every owner row/query. Public/global metadata does not disclose owner-specific grants, connection state, approval content or event data.
- Skill execution continues through the existing Skill Forge broker and existing MCP/browser executors; no duplicate broker or orchestration layer is introduced.
- Existing grant, approval, halt, audit-event, lease-token and revision checks remain enforced server-side.
- All migrations are additive and idempotent first; no production data mutation/deletion is performed by this design document.

## Acceptance gates before implementation

1. Every catalog consumer and owner-scope is mapped with source references.
2. A migration plan preserves old catalogs and history with tested rollback/read compatibility.
3. Normalized schema and SQL are tested against the actual supported DB engines; no assumed extension.
4. Cursor pagination is stable, owner-isolated, indexed, and safe against malformed cursors or filter injection.
5. New API actions avoid full-catalog writes; compatibility behavior is documented and covered.
6. Harvest upserts are idempotent and resumable under crash, partial source failure, retry and stale lease.
7. Owner overlays cannot alter security-relevant source fields or grant permissions.
8. Synthetic scale measurements disclose dataset size, environment, and limits; no unsupported million-row claim.
9. APEX, migration rehearsal, full suite, typecheck, lint, build and hosted checks pass before marking implementation verified.

## Open design questions

- Does the supported production SQL environment guarantee generated stored columns and the expected text-search semantics? Verify before finalizing index DDL.
- What are the actual account/global catalog read/write rates and configured database engine(s)? Not queried in this session.
- How should duplicate shared records with prior owner-specific edits be represented without changing current owner-visible precedence?
- Which record-change retention policy is appropriate? No retention duration is assumed here.
- Does the current Skill Forge UI need an exact total count, or can it present page-local counts and an approximate/async total at scale?
