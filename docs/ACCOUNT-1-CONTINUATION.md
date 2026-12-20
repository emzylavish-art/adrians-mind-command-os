# Account 1 continuation checkpoint

**Date:** 2026-12-15 (UTC; date supplied by the active engineering environment)
**Branch:** `arena/a104e426-adrians-mind-command-os`
**Working branch:** `arena/a104e426-adrians-mind-command-os`; voice-registry commit `ebf62a169b89c8dbbdd64a6ff365b44868ec714c` is pushed in open PR #165. Its exact-head GitHub checks all reported success. This continuation and the APEX record `.apex/records/account-settings-voice-registry.json` capture the follow-up; no merge or production action occurred.
**Merged PRs:** #153 (`63783988a106da9747c46de8fe82dd88ccec654e`) and #163 (`4262cd52279bbfdf95a530385eb290138387a85b`) merged to main; the PR #155 Kimi changes were integrated through #164 (`79d926609b0f90e4bfc55f328913bc08d70a78b9`). These code merges did not authorize or perform a production deployment.
**Hosted verification:** historical 29-check exact-head verification remains specific to its recorded heads. For the Kimi integration, GitHub reported successful `test`, `python-contract`, and Vercel deployment checks on PR #164. Local real-PostgreSQL concurrency validation was skipped without `KIMI_TEST_DATABASE_URL`; do not claim it was exercised by that local run.

## Current responsibilities and ownership

- Continue Account 1 work on settings ecosystem, capability metadata/catalog foundations, shared contracts, integration validation, architectural inventory, and production-readiness records.
- Respect Account 2 dashboard, Account 3 adapters/orchestration, and Account 4 visual implementation ownership. No other account branches were read.
- No multi-agent deployment tool is exposed in this session. No specialist agents have been claimed as launched; cover responsibilities through bounded sequential reviews.
- Notion connector lookup returned `disconnected`. No live Notion content was read; repository docs contain historical blueprint-source notes. Continue from repository evidence without blocking on Notion.

## Existing Skill Forge delivery preserved

- Skill Forge harvesting/recovery, stale-worker fencing, owner approvals/events, broker safeguards, and earlier verification history remain intact. No harvest, paid API call, execution, merge, or production deployment occurred in this continuation.
- Removed the arbitrary parser-level 10,000-record ceiling in `3376c08`; a synthetic 10,001-record regression passes. This is a validator fix only, not proof of scalable persistence, API payload handling or search.
- Verification for the parser change: focused tests 37 passed; full `npm test` 4,454 passed, 0 failed, 6 skipped; typecheck, scoped ESLint, production build, `git diff --check`, and APEX base gate passed.
- Code and checkpoint documentation were pushed in `74a8f4a`. The architecture inventory is refreshed for the ceiling removal and accurately retains JSONB/full-response/client-filtering scale caveats.
- Hosted CI for `b86514f` completed successfully: all 29 check runs passed, including APEX, build, typecheck, migration rehearsal, full test suite/unit shards, browser/accessibility/WebKit, native-vault and application builds. The immediately preceding `74a8f4a` run was superseded/cancelled by the newer head; the completed `b86514f` run is the authoritative verification.

## Architecture audit findings

See `docs/ACCOUNT-1-ARCHITECTURE-INVENTORY.md` for the evidence-based repository snapshot. Highest-priority gaps:

1. Skill Forge owner/global catalogs and history are whole JSONB documents/snapshots; API and UI operate on full catalogs; no pagination/indexed search or scale benchmark exists.
2. Settings have feature-specific persistence and validation but no central settings-definition registry was found. Account preference localStorage is owner-namespaced and local to a browser; OS-shell appearance/contrast/motion use distinct unscoped keys.
3. Appearance precedence is split across `amcos.theme.v1` (`data-theme` dark/light/system), OS shell `adrian:os-theme` (`data-adrian-theme` obsidian/graphite/daylight), app-level `MOTION_KEY` and OS `adrian:os-motion`, account interface appearance preferences, and accessibility text-scale/spacing settings. Multiple controls can coexist and apply separate document attributes. No unified precedence, migration, or cross-device settings contract is verified.
4. Seed catalog contains 20 records over 10 taxonomy categories; 7 harvester source URLs are configured. Live production catalog size/source availability remain unknown.

## Current design work

`docs/CAPABILITY-REGISTRY-SCALE-DESIGN.md` proposes normalized shared metadata plus owner overlays, resumable backfill, server-side indexed cursor pagination, compatibility stages, security invariants and acceptance gates. `docs/CAPABILITY-REGISTRY-SCALE-IMPLEMENTATION-READINESS.md` records the actual DB/migration contract and consumers. The audit confirms Postgres via `pg`/Neon when a URL is configured and local PGLite otherwise; legacy owner docs are full snapshots, not clean overlays. Committed in `f26cc9f`, Stage 1 adds `migrations/0045_skill_forge_catalog_records.sql` with shared and owner row tables/indexes and RLS, but no data copy or runtime use. Its exact SQL has synthetic PGLite apply/replay coverage, including cross-owner same-ID separation; `1c0a844` adds a synthetic owner-first parity test for rejected/disabled MCP metadata and a disabled proposal. All 29 hosted checks passed on `1c0a844`. These checks validate only the schema foundation and existing merge semantics; they do not implement runtime row reads/backfill. No live DB/data change, cutover, Postgres scale benchmark, or deployment has occurred.

Committed and pushed at `9fb909a`, `src/lib/mind/settings-definitions.ts` is the first descriptive registry slice for nine verified existing definitions. It separates owner-namespaced browser preferences from raw device localStorage, records cross-device sync as false, and links overlapping contrast/motion controls. It does not change settings UI, writers, precedence, or synchronization. Focused tests, typecheck, scoped ESLint, build, full suite (4,457 passed, 0 failed, 6 skipped), staged/base APEX gates, and all 29 hosted runs passed on `9fb909a`. The next catalog schema slice and parity test are committed later at `f26cc9f` and `1c0a844`; the complete suite on the latest code passed 4,459 tests, 0 failed, 6 skipped (4,465 total).

## Latest catalog work

Synthetic-only checkpoint/restart and history compatibility rehearsals shipped in `5a4bf19`. PGlite fixtures read legacy JSONB snapshots, commit row writes/cursor advancement atomically, resume deterministically, verify reconciliation, roll back interruption, reject changed source revision/hash, hide partial/stale generations from a synthetic completion-gated read, and prove migrations preserve existing catalog revisions/history while leaving new tables empty. Seed/global and owner/global merge-order fixtures cover the two current reader source combinations. Focused migration tests passed (12); Skill Forge tests passed (31); the full suite passed (4,463 passed, 0 failed, 6 skipped); typecheck, scoped ESLint, build, diff check, staged/base APEX passed. All 29 hosted checks passed for exact commit `5a4bf194a0a91d9ee663dca49b6a8ca6c01001c3`. Build warnings are existing bundler/PGlite warnings. No runtime reads/writes changed; JSONB/history remains authoritative. Migration 0046 is additive and unused by runtime; no production database was queried or changed.

## Latest synthetic concurrency fixture

The source-locking review is documented in `docs/CAPABILITY-REGISTRY-SCALE-IMPLEMENTATION-READINESS.md`. `scripts/skill-forge-catalog-backfill.test.mjs` now has a deterministic in-process lock scheduler: a second batch pauses after reading the owner source, a competing expected-revision owner edit queues behind it, the batch fails after a row write, and the assertions prove the failed batch leaves the prior cursor/rows intact before the winner advances revision and appends history. Stale checkpoint resume is rejected; the stale generation is hidden, then restart imports the winner and removes absent rows only after completion. This models protocol ordering only; it does not validate real PostgreSQL locks or isolation. Focused migration/backfill/plan suites passed 16/16; full suite passed (4,467 passed, 0 failed, 6 skipped); typecheck and scoped ESLint passed. Final staged/base APEX and diff checks, push, and exact-head hosted workflows remain. No runtime row access, production query, database lock test, or operational job was added.

## Current continuation queue

1. The Skill Forge parser, catalog schema/backfill rehearsal, and parity work recorded above are merged through PR #153. Keep the JSONB source/revision/history contract authoritative until a separately reviewed parity and cutover plan is complete; real PostgreSQL lock/isolation evidence is still required before runtime row access.
2. Kimi durable receipts were integrated through #164; the receipt migration is 0047 after Skill Forge 0045/0046. The local real-PostgreSQL harness was skipped without `KIMI_TEST_DATABASE_URL`; do not equate synthetic fixtures or the local skip with hosted PostgreSQL validation.
3. Settings registry follow-up in this branch expands the descriptive catalog from 9 to 14 verified entries, including voice stages, owner-keyed dictation routing, dictation preferences/history, and voice behavior/device settings. It does not alter UI, storage, provider dispatch, or synchronization. Transcript history is sensitive; new writes are truncated and previous rows are not length-normalized.
4. Next settings slice: build the remaining settings lifecycle matrix from each actual control to persistence, owner scope, runtime consumer, validation/error path, and test evidence. Prioritize model/provider routing, notifications, cloud-browser permissions, resource/security controls, and server-backed settings; defer appearance precedence/migration until the consumer map is complete.
5. Continue Account 1 capability metadata/catalog foundations with deterministic seed versioning and a real PostgreSQL lock/isolation rehearsal before runtime row reads/writes. Any live-data runner needs an independently reviewed plan and owner authorization.
6. Preserve ownership boundaries: Account 2 dashboard, Account 3 adapters/orchestration, and Account 4 visual implementation stay with their owners. No production database change, backfill, storage cutover, or production deployment is authorized or performed.
