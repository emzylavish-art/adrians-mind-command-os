# Account 1 architecture inventory

**Evidence snapshot:** current checkout on `arena/a104e426-adrians-mind-command-os`, including parser change `3376c08`, scale design `b86514f`, settings-registry commit `9fb909a`, and the additive catalog-row schema foundation now in progress. This is repository inspection and synthetic PGLite validation, not a live production audit. No production database was queried and no live harvest or external capability execution was performed.

Status labels: **verified existing** means code/schema/docs exist; **verified functional** means a relevant automated test or hosted check exercised the behavior; **incomplete** means some of the lifecycle exists but the full requested behavior is not present; **unknown** means the repository does not establish the claim.

## Executive summary

- The repository has multiple mature settings surfaces and several persistence patterns. A first typed, descriptive settings-definition registry now covers nine verified preference entries; it does not own storage or validate writes. Settings overall remain distributed across account-scoped browser storage, server-side owner/workspace records, and direct browser storage. This is **verified existing; registry and settings-wide completeness are incomplete**.
- `AccountPreferencesProvider` namespaces browser local-storage keys by owner ID and provides an in-memory session fallback. It prevents accidental reuse of another account's local settings, but is not cross-device/server synchronization. **Verified existing** by `account-preferences.ts` and its tests.
- Appearance/accessibility controls are split across multiple authorities: account `InterfacePrefs` (`mind.interface.v2` via owner-namespaced account preferences); app shell dark/light/system (`amcos.theme.v1` → `data-theme`); OS shell `obsidian | graphite | daylight` (`adrian:os-theme` → `data-adrian-theme`); app-level motion choice (`MOTION_KEY`); OS motion/contrast (`adrian:os-motion`, `adrian:os-contrast` → `data-adrian-*`); and account accessibility text scale/spacing/contrast. Some controls overlap but apply different DOM attributes/stores. A single application-wide source, ownership policy, and full precedence/migration model are **not verified**.
- Skill Forge is a validated, owner-scoped catalog with a separate global harvest catalog, history, provenance-by-source-URL, status, permissions, brokered execution, approval records, and event evidence. Its current scale design is not suitable for an arbitrarily growing catalog: each owner/global catalog is a JSONB document, reads and writes load/replace whole arrays, `/api/mind/skills?view=forge` returns the whole merged catalog, and the client searches in memory. The parser's arbitrary 10,000-row ceiling has been removed and a 10,001-row synthetic validation test passes; this is not a large-catalog storage/search implementation. **Scale architecture remains incomplete**.
- The Skill Forge catalog seed currently contains **20 records across all 10 taxonomy categories**. The harvester knows **7 configured public directory URLs** and GitHub has a separate public-skill-source inspector; this is not evidence that any source has been live-harvested or that external tools are executable. No database connection was used to establish the live catalog count.
- The existing MCP registry is separate from Skill Forge and must remain the execution/configuration authority for MCP connections. It has owner-scoped records, encrypted secrets when configured, enabled/disabled state, and existing transport/policy enforcement. Skill Forge binds only to an exact currently-listed owner MCP tool and still goes through the existing registry caller.
- The previously unfinished scheduled-harvest reliability work is committed and pushed. PR #153 remains open/draft. The settings registry is committed at `9fb909a`; all 29 hosted check runs for that exact head completed successfully, including APEX, full test shards, typecheck, build, runtime verification, browser/accessibility/WebKit, migration rehearsal, and native builds. The current catalog-row migration slice has not yet been committed or hosted-verified.
- No specialist multi-agent orchestration tool is exposed in this session. No agents are claimed as launched; work is being sequenced with explicit ownership boundaries.

## Settings inventory (initial pass)

| Area | Existing implementation | Persistence / behavior evidence | Status and open gap |
|---|---|---|---|
| Account preference namespace | `src/lib/mind/account-preferences.ts`; `src/components/mind/account-preferences-context.tsx` | Keys become `amcos.account-preferences.v1.<owner>.<key>`; storage absence falls back to per-provider memory; `account-preferences.test.ts` checks owner isolation and no legacy-key adoption. | **Verified functional locally.** Local to browser/device; no general sync or definition registry. |
| Interface/startup/shortcuts/custom color and font | `src/lib/mind/interface-preferences.ts`; `src/components/mind/interface-settings.tsx` | Stored as `mind.interface.v2` through the account preference provider; schema-like read validation, shortcut conflict rules, keyboard import validation, contrast check, and runtime CSS-variable application are present. | **Existing; lifecycle is feature-specific.** Not centrally registered. Full reload/theme compatibility coverage requires targeted audit. |
| OS-shell theme | `src/components/mind/os-shell-events.ts`, `os-shell-rail.tsx`, `os-design-tokens.css` | `adrian:os-theme`, `adrian:os-contrast`, `adrian:os-motion` are direct browser local-storage keys; apply functions set `data-adrian-theme`, `data-adrian-contrast`, `data-adrian-motion`. | **Existing and separate from account `InterfacePrefs`.** No `system` theme mode in this contract; raw keys are not owner-namespaced. Verify intended cross-account/device semantics and initial hydration before consolidating. |
| Accessibility | `src/lib/mind/accessibility-preferences.ts`; `src/components/mind/accessibility-settings.tsx` | Account preference storage; text scale, contrast, spacing; callback applies changes. Motion is explicitly a separate OS-shell preference. | **Existing; partial overlap** with OS-shell contrast/motion; requires contract/precedence audit. |
| Permission/security controls | `workspace-control-center.tsx` and server route/service modules; migrations include resource authority, MFA/passkeys, notification revisions, etc. | Several security settings are server-side and owner-checked; specific controls require per-feature tests. | **Existing in multiple domains.** No single inventory or registry currently proves complete coverage. |
| Provider/model/voice preferences | `src/lib/mind/skill-preferences.ts`, `model-routing*`, `voice-preferences.ts`, `voice/route-preferences.ts`, `environment-model-catalog*`, provider settings components. | Mix of owner-scoped account preferences and server-side encrypted provider/connector records. | **Existing, non-uniform.** Need map each setting from control to authoritative consumer and persistence. No assumption that a subscription supplies API access. |
| Connections/credentials | `src/lib/mind/connectors/*`, `src/lib/mind/mcp/registry-store.ts`; connector settings components | Server-side auth/token paths and encryption; public MCP summaries redact token/env values. | **Verified existing contracts; feature-specific tests present.** Secrets must remain out of client and registry metadata. |
| Notifications, schedules, memory/context, storage, browser, skills | Numerous focused components and server modules; migrations include notifications, scheduled worker heartbeat, managed browser, memory/policy and Skill Forge. | Feature-specific persistence/services; no single end-to-end audit has yet checked every control against runtime. | **Existing but completeness/functionality per control is not globally verified.** |
| Settings definition registry | `src/lib/mind/settings-definitions.ts`; 9 initial entries covering interface prefs, account accessibility, app/OS theme and motion, and selected appearance/voice reset keys. | Descriptive metadata only: stable IDs, category, owner scope, existing persistence adapter/key, schema version, sensitivity, owning module, runtime-contract reference, overlap links, and explicit no-cross-device-sync flag. Three tests check uniqueness, overlap references and key/source alignment. | **Initial verified slice; not a full registry.** It does not replace existing stores or introduce validation/write behavior; inventory the remaining controls before calling coverage complete. |

### Settings work queue

1. Trace settings-page navigation and all setting components to their actual persistence and runtime consumers; classify each as functional, incomplete, broken, or unknown.
2. Define a shared appearance contract only after mapping consumers and deciding account-vs-device scope; do not silently merge the two current theme systems.
3. Expand the initial descriptive settings registry to all inventoried controls (stable IDs, scope, type, validation, sensitivity, owner module, version), without replacing existing stores or introducing a parallel persistence source.
4. Add cross-device persistence only where an existing server-backed preference contract exists or an approved migration is designed; do not claim local browser storage is account synchronization.

## Skill, tool, provider, and executor inventory

| Domain | Current state | Status / boundaries |
|---|---|---|
| Skill catalog | `src/lib/mind/skills/registry.ts`, `catalog.json`, `catalog-text.ts` | Typed skill records and 10 fixed primary categories; 20 seed records. The arbitrary `MAX_SKILLS = 10_000` validator ceiling was removed; a synthetic regression validates 10,001 records. The fixed-record parser cap is gone, but storage/read/search remain whole-catalog. |
| Skill persistence/history | Migration `0044_skill_forge.sql`; `skill-forge.server.ts`; additive, unused row schema in migration `0045_skill_forge_catalog_records.sql` | Current owner/global readers and writers still use single JSONB documents with full-snapshot history and optimistic revision control. Migration 0045 adds separate shared and owner record tables with facet/name indexes, complete record JSONB, and RLS enabled, but performs no backfill and is not consumed by runtime code. Synthetic PGLite migration/replay test verifies legacy JSONB remains untouched and distinct owners can hold same-ID records; a synthetic legacy merge regression checks owner-first metadata semantics. |
| Catalog UI/API | `src/routes/api/mind/skills.ts`, `src/components/mind/skill-forge-panel.tsx` | Owner-authenticated; current Forge GET returns full catalog, grant map, approvals and event list; filter/search/count are client-side. Save sends a full catalog. No cursor pagination or indexed catalog query. |
| Harvester | `src/lib/mind/skills/harvester.ts`, scheduled entry in `skill-forge.server.ts` | 7 public directory sources; HTML/JSON/CSV parsing; no credentials; per-response byte and row bounds; partial source failures retained; daily scheduling after success, short retry after ordinary failure, expiring lease/reclaim and stale-lease fencing. |
| Harvest scope/evidence | `docs/SKILL_FORGE.md`, migration 0044 | Records from directories are pending, disabled, link-only and unverified. No live harvest was performed in this inspection; directory availability/terms and capability metadata are not inferred. |
| Identity/deduplication | `canonicalSkillName`, `dedupeSkillRecords` in `registry.ts` | Current dedupe canonicalizes names; source URLs are accumulated. Domain/publisher/repository identity confidence and explicit duplicate-review workflow are not represented, so name collisions and rebrands remain a quality risk. |
| Taxonomy | `SKILL_CATEGORIES`, `skillCategoryForText` | Exactly the ten approved primary categories; assignment is deterministic keyword matching, with owner manual reclassification. Evidence/confidence is not currently stored. |
| MCP registry | `src/lib/mind/mcp/registry.ts`, `registry-store.ts`, `migrations/0016_mcp_call_approvals.sql` and related migrations | Separate owner-scoped registry and execution path; command servers default disabled; HTTP/MCP validation, stdio env policy, secret redaction/encryption, DNS pinning, call contracts and emergency-stop checks have dedicated tests. Not a Skill Forge catalog substitute. |
| Other registries/catalogs | `provider-catalog.ts`, `environment-model-catalog*`, `connector-catalog.server.ts`, `plugin-catalog.ts`, `component-catalog.ts` | Multiple domain-specific catalogs exist. Avoid creating a duplicate generic tool registry without a concrete cross-domain contract and migration plan. |
| Skill-to-executor binding | Skills API + `skills/broker.ts` | An accepted/enabled skill still requires granted scopes; exact owner MCP tool or allowlisted native adapter is required. High/critical calls require an exact one-use owner approval; approval consumption and `running` event insert are atomic. Broker owns enforcement, not catalog content. |
| Lifecycle/event evidence | Migration 0044 and server functions | Review status, enabled, health, grants, approval status, events and harvest history exist. Several requested lifecycle states (e.g. archived/retired/deprecated) are not explicit in the current record schema. |
| Live catalog size / performance | Database state unavailable in this session | **Unknown.** No live DB query, scale benchmark, million-row load, pagination benchmark, or production catalog count is claimed. |

### Catalog work queue

1. Continue from the additive but runtime-unused row schema in migration 0045. Next specify and test lossless, idempotent backfill/checkpoint behavior and synthetic catalog parity; only after that implement dual-read/indexed lookup, then pagination and per-record writes. The parser's fixed row-count ceiling is removed, but current endpoint behavior remains whole-catalog. Design: `docs/CAPABILITY-REGISTRY-SCALE-DESIGN.md`; repository audit and staged readiness: `docs/CAPABILITY-REGISTRY-SCALE-IMPLEMENTATION-READINESS.md`.
2. Make history delta/event-oriented or otherwise avoid duplicating a growing full catalog per revision; define retention based on operational policy rather than a product-count ceiling.
3. Add explicit identity candidates/confidence and source provenance/version fields; avoid name-only automatic merges.
4. Add indexed server-side filtering and pagination; benchmark synthetic datasets with disclosed sizes. Do not state million-row readiness until actually measured.
5. Keep batch and payload bounds at the ingestion/security boundary, document them as operational guardrails, and make tunable values configurable where justified; these do not imply a maximum catalog size.
6. Expand explicit lifecycle states and evidence only with a compatible data migration and state-transition tests.

## Shared architecture and integration boundaries

- Skill Forge is additive and deliberately does not replace the MCP registry, existing permission center, managed-browser service, or orchestrator (`docs/SKILL_FORGE.md`).
- Actual MCP execution remains in `src/lib/mind/mcp/registry.ts`; actual Skill Forge authorization/dispatch is in `src/lib/mind/skills/broker.ts` and its server/API wiring. Catalog rows cannot grant themselves permission.
- Settings and visual consumers already use more than one appearance contract. Account 1 owns any future shared state/token interface; dashboard and other visual-surface implementation ownership remains with the relevant accounts. No other account branch was inspected in this pass.
- Existing project docs include `docs/INTEGRATIONS.md`, `docs/INTEGRATION-CHECK-2026-12-18.md`, and historical C1/C2/C3/C4 audits; historical branch statements are not treated as current state without checking the current branch.
- Current branch: `arena/a104e426-adrians-mind-command-os`; settings-registry head `9fb909af25eddfe24935dbafd4fcd3f155f6dcad` passed all 29 hosted check runs. The subsequent in-progress catalog-row schema files are local/uncommitted and not hosted-verified. PR #153 remains open and draft. No merge or production deployment was performed.
- A Vercel PR check is green, but that check is not authorization for an owner-directed production release. No production behavior was inspected.

## Blueprint/source availability

- The connected Notion integration is disconnected in this session, so no live Notion page was read. Repository document `docs/NOTION_BLUEPRINT_SOURCES.md` records historical source-page references and summarized requirements; this inventory treats that as repository documentation, not a fresh Notion verification.
- Available first-party repository architecture references include `docs/ADRIAN_OS_KIMI_MASTER_BLUEPRINT.txt`, `docs/IMPLEMENTATION_ARCHITECTURE.md`, `docs/COMMAND_CENTER_TARGET_ARCHITECTURE.md`, `docs/AGENT_AUTONOMY_AND_APPROVAL_CONTRACT.md`, `docs/SECURITY_AND_PERMISSIONS.md`, `docs/SKILL_FORGE.md`, `docs/CAPABILITY-REGISTRY-SCALE-DESIGN.md`, `docs/CAPABILITY-REGISTRY-SCALE-IMPLEMENTATION-READINESS.md`, and `docs/INTEGRATIONS.md`.
- No external research or source claims are needed for the findings above. This pass did not verify current third-party API/pricing/licensing statements.

## Integration/release status

- Account submissions inspected in this pass: none; no other account branches were read.
- PR #153: open/draft, latest pushed head `9fb909af25eddfe24935dbafd4fcd3f155f6dcad`; do not merge.
- The complete hosted check set on `9fb909a` concluded with all 29 check runs successful. The current local, schema-only 0045 migration slice awaits final APEX and hosted verification.
- Local verification after removing the arbitrary record-count ceiling: 37 focused Skill Forge/migration tests pass, including 10,001 synthetic catalog records; full `npm test` passed 4,454, failed 0, skipped 6 (4,460 total); `npx tsc --noEmit`, scoped ESLint, production build and APEX base gate passed.

## Risks / unknowns

1. Large-catalog architecture is currently constrained by JSONB whole-catalog documents, full-result HTTP reads/writes, client-side filtering, and operational request-size bounds. The parser no longer imposes a product-level record-count ceiling; no large-scale performance is validated.
2. Account preferences are locally persistent but are not generally synchronized between devices; separate global theme keys may not honor account isolation.
3. No live production DB, deployment behavior, secrets, current catalog volume, source reachability, or third-party API state was queried.
4. Current metadata identity confidence and lifecycle states are less expressive than the long-term capability governance contract.
5. Existing work must remain additive: preserve old records, access controls, event history, MCP and orchestration boundaries during any migration.

## Next concrete work

1. Keep this continuation checkpoint current as evidence changes.
2. Review `docs/CAPABILITY-REGISTRY-SCALE-DESIGN.md` against actual SQL backend/migration support; design and test an additive catalog/API migration before implementing it.
3. Continue the settings lifecycle matrix, then address appearance source-of-truth only after scope/consumer and account-vs-device mapping.
4. Re-run security/ownership review and the relevant gates; push work only on this branch and keep PR #153 open/draft.
