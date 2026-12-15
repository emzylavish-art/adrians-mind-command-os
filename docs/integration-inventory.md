# Integration Inventory

Generated on branch `arena/53159b74-adrians-mind-command-os` at base commit `f82ced7` (`0` commits behind `origin/main`, `13` ahead). No files were deleted, renamed, or overwritten during this inventory.

## Summary Counts

- **Focus scan (`src/lib/auth/` + persona/router/prompt/memory/skill/dispatch/limits):** 83 modules (76 live, 6 test-only, 1 dynamically loaded via `vite.config.ts`)
- **Full `src/lib/mind/` non-live scan:** 53 modules with 0 static production importers (12 barrel/declaration files, 1 dynamic Web Worker, 1 registered RPC gate, 39 test-only/inactive modules)
- **`config/`:** 1 JSON config (`config/initiative-execution.json`), live
- **`skills/`:** 89 `SKILL.md` directories, **89 / 89 synced** with `src/lib/mind/skill-catalog.generated.ts` (`0` missing, `0` SHA-256 mismatches, `0` extras)
- **Test inventory:** 642 test files on disk (`592` in `src/`, `50` in `scripts/`), **642 / 642 registered** in `scripts/test-inventory.mjs` (`0` unregistered; no top-level `tests/` directory)
- **`scripts/`:** 102 non-test scripts (`66` referenced by `package.json`/workflows/src/multiple scripts; `36` standalone/single-ref automation or diagnostic scripts)
- **`docs/`:** Prior audit, verification, REA, five-way, and feature docs inventoried below

---

## Phase 1 — Core Module Inventory

### A. `src/lib/mind/` — Persona, Router, Prompt, Memory, Skill & Guard Modules

| Module Path | What It Does | Status | Depends On It (Prod) | Depends On | Risk |
| --- | --- | --- | --- | --- | --- |
| `src/lib/mind/persona-router.ts` | Dual-mode classifier, 5 production guards, prompt builder, SHA-256 hash logger | live | `prompt.ts`, `persona-router.server.ts`, `eval-persona-router.mjs` | `config/initiative-execution.json`, `conversation-context.ts`, `skill-catalog.generated.ts` | medium |
| `src/lib/mind/persona-router.server.ts` | Derives `priorLabels` from history; fail-soft insert to `router_classifications` | live | `turn.server.ts` | `db.ts`, `persona-router.ts` | medium |
| `src/lib/mind/prompt.ts` | `assembleTurn()` system-prompt builder with optional `personaRouting` & memory boundaries | live | `turn.server.ts`, `memory/skip.ts` | `eve-operator.ts` (via `model-consult.ts`), `persona-router.ts`, `personalities/index.ts`, `conversation-context.ts`, `media/*`, `skill-activation.ts` | high |
| `src/lib/mind/eve-operator.ts` | `eveInstructions`, behavioral hooks, navigation/cards, standalone key regex | live | `model-consult.ts`, `voice-live/session-instructions.ts`, UI | `app-location.ts`, `palette.ts` | high |
| `src/lib/mind/model-consult.ts` | `ADRIAN_MIND_IDENTITY`, multi-model orchestration planner | live | 23 prod importers | `eve-operator.ts`, `execution-plan.ts`, `provider-catalog.ts`, `provider-receipt.ts`, `stream.ts` | high |
| `src/lib/mind/decision-router.ts` | Skill suggestion scorer & abstain rules | live | 3 prod importers (`skill-activation.ts`, etc.) | none (pure) | low |
| `src/lib/mind/three-tier-router.ts` | Tier 1/2/3 local-vs-cloud router & idle unload state machine | registered (test-only) | 0 (`three-tier-router.test.ts:13`) | none (pure) | low |
| `src/lib/mind/persona-select-action.ts` | Explore persona failure banner & retry wrapper | registered (test-only) | 0 (`persona-select-action.test.ts:14`, text check in `integration-persona-explore.test.ts:54`) | `failure-states.ts`, `personas/directory.ts`, `personas/selection.ts`, `retry-fidelity.ts`, `types.ts` | low |
| `src/lib/mind/personalities/index.ts` | 8 conversational style profiles incl. Unhinged & bounded custom style | live | 8 prod importers | `control-chars.ts` | low |
| `src/lib/mind/personas/index.ts` | Barrel for persona directory/categories/selection | live | 2 prod importers | `categories.ts`, `directory.ts`, `selection.ts` | low |
| `src/lib/mind/personas/categories.ts` | Persona category taxonomy | live | 2 prod importers | none | low |
| `src/lib/mind/personas/directory.ts` | Build/filter persona catalog cards | live | 3 prod importers | `categories.ts`, workspace types | low |
| `src/lib/mind/personas/selection.ts` | `selectPersona()` & persistence helper | live | 5 prod importers | `directory.ts`, `types.ts`, storage | medium |
| `src/lib/mind/skill-activation.ts` | Account-scoped reviewed skill activation & receipts | live | 13 prod importers | `skill-library.ts`, `decision-router.ts`, `skills.ts` | medium |
| `src/lib/mind/skill-catalog.generated.ts` | Bundled `BUNDLED_SKILLS` snapshot (89 entries) | live | `skill-instructions.server.ts`, `persona-router.ts` | none (generated) | medium |
| `src/lib/mind/skill-instructions.server.ts` | Reads/reviews `skills/*/SKILL.md` with SHA-256 revision locking | live | `routes/api/mind/skills.ts`, turn helpers | `db.ts`, `skill-catalog.generated.ts`, `node:fs`, `node:crypto` | medium |
| `src/lib/mind/skill-library.ts` | Immutable draft skill storage schema | live | 4 prod importers | none | low |
| `src/lib/mind/skill-plan.ts` | Skill execution planning helper | live | 1 prod importer | 1 local dep | low |
| `src/lib/mind/skill-preferences.ts` | Client `v2` manual/auto skill toggle store | registered (test-only) | 0 (`c1-research-skills.test.ts:12`) | `skills.ts` | low |
| `src/lib/mind/skill-refresh.ts` | Pure refresh-metadata helper | registered (test-only) | 0 (`handy-dictation.test.ts:5`) | `skills.ts` | low |
| `src/lib/mind/skill-tools.ts` | Tool binding descriptor helper for skills | live | 1 prod importer | 2 local deps | low |
| `src/lib/mind/skills.ts` | Built-in skill catalog definitions | live | 5 prod importers | 3 local deps | low |
| `src/lib/mind/workflow-skills.ts` | Reusable chat-to-skill workflow capture | live | 4 prod importers | 4 local deps | low |
| `src/lib/mind/adrian-os-skill.ts` | Standing Adrian OS builder skill helper | live | 2 prod importers | none | low |
| `src/lib/mind/memory/index.ts` | Barrel re-exporting 6 live memory modules | registered (test-only) | 0 (`file-persist.test.ts:10`, `memory-mount.test.ts:13`) | `relevant.ts`, `constants.ts`, `sanitize.ts`, `skip.ts`, `signal.ts`, `owner-ops.ts` | low |
| `src/lib/mind/memory/constants.ts` | Memory text length caps | live | 3 prod importers | none | low |
| `src/lib/mind/memory/context-policy.ts` | Client/server memory scoping policy | live | 5 prod importers | 1 dep | medium |
| `src/lib/mind/memory/conversation-recall.ts` | Excerpt recall helper | live | 1 prod importer | 1 dep | low |
| `src/lib/mind/memory/dispatch-policy.ts` | Pure dispatch memory guard rules | live | 3 prod importers | 6 deps | medium |
| `src/lib/mind/memory/dispatch-policy.server.ts` | Server memory dispatch enforcement | live | 3 prod importers | 5 deps | high |
| `src/lib/mind/memory/maintenance.ts` | Memory pruning/dedupe helpers | live | 3 prod importers | 1 dep | low |
| `src/lib/mind/memory/owner-ops.ts` | Owner memory CRUD helpers | live | 6 prod importers | 5 deps | medium |
| `src/lib/mind/memory/policy.server.ts` | Applies owner memory settings on turns | live | 6 prod importers | 2 deps | high |
| `src/lib/mind/memory/relevant.ts` | Ranks memories for turn retrieval | live | 7 prod importers | none | low |
| `src/lib/mind/memory/sanitize.ts` | Memory text sanitization | live | 3 prod importers | 1 dep | medium |
| `src/lib/mind/memory/signal.ts` | Turn memory save signal | live | 3 prod importers | none | low |
| `src/lib/mind/memory/skip.ts` | Refuses memory injection when memory is off | live | 1 prod importer | `prompt.ts`, 2 deps | high |
| `src/lib/mind/worker-heartbeat.server.ts` | Reads/writes `mind_worker_heartbeat` (Neon) with `.data/worker-status.json` fallback | **orphaned (Wave 1 target)** | 0 | `db.ts`, `worker-health.ts`, `node:fs` | low |
| `src/lib/mind/worker-health.ts` | `interpretWorkerHealth()` staleness evaluator | live | `server.ts`, `routes/api/mind/dashboard/health.ts` | none | low |
| `src/lib/mind/control-chars.ts` | Zero-regex ASCII control-char utilities | live | 11 prod importers | none | low |
| `src/lib/mind/request-body.ts` | `readJsonObjectBody()` capped/prototype-safe JSON parser | live | 48 prod importers | `control-chars.ts` | high |
| `src/lib/mind/dispatch-attempt.ts` | `reserveDispatchAttempt()`, `runSettledDispatch()`, digest context | live | 12 prod importers (incl. `voice/call.server.ts`) | `node:crypto`, `financial-policy.ts` | high |
| `src/lib/mind/financial-policy.ts` | Pure spend/free-only policy types & checks | live | 10 prod importers | none | high |
| `src/lib/mind/financial-policy.server.ts` | Live monetary reservation/settlement policy enforcement | live | 7 prod importers | `db.ts`, `financial-policy.ts` | high |
| `src/lib/mind/limits.ts` | Size & per-owner rate limits | live | 11 prod importers | 1 dep | high |
| `src/lib/mind/knowledge-limits.ts` | Knowledge passage bounds | live | 3 prod importers | none | low |
| `src/lib/mind/adrian-pc.server.ts` | Paired Windows PC execution bridge | live | 2 prod importers | 3 deps | high |
| `src/lib/mind/voice/limits.ts` | Voice size/duration caps | live | 3 prod importers | none | low |
| `src/lib/mind/voice-cloning/limits.ts` | Voice clone validation limits | live | 5 prod importers | 1 dep | low |
| `src/lib/mind/voice/call.server.ts` | In-app Speak call route handler (rate-limited, `freeOnly`, `reserveDispatchAttempt`) | live | `routes/api/mind/voice/call.ts` | `bearer.ts`, `request-body.ts`, `dispatch-attempt.ts`, `usage.server.ts`, `halt.server.ts` | high |

### B. `src/lib/auth/` — Auth & Hardened Route Guards

| Module Path | What It Does | Status | Depends On It (Prod) | Depends On | Risk |
| --- | --- | --- | --- | --- | --- |
| `src/lib/auth/bearer.ts` | Strict RFC 6750 `readBearerToken()` | live | 64 prod importers (all hardened API/lib handlers) | none | high |
| `src/lib/auth/verify.server.ts` | `requireUserId()`, `getSessionUser()`, loopback preview gate | live | 67 prod importers | 5 deps | high |
| `src/lib/auth/session-resolution.ts` | `sessionErrorStatus()`, `SessionResolutionError` | live | 43 prod importers | 1 dep | high |
| `src/lib/auth/session-http.ts` | Hardened session HTTP helpers | live | 2 prod importers | 3 deps | high |
| `src/lib/auth/client.ts` | Browser Better Auth/Supabase client | live | 35 prod importers | 6 deps | high |
| `src/lib/auth/use-current-user.ts` | React current-user hook | live | 17 prod importers | 5 deps | high |
| `src/lib/auth/middleware.ts` | Auth middleware for server functions | live | 9 prod importers | 5 deps | high |
| `src/lib/auth/server.ts` | Better Auth server configuration | live | 9 prod importers | 14 deps | high |
| `src/lib/auth/isolation.server.ts` | Cross-site / origin isolation middleware | live | 6 prod importers | 1 dep | high |
| `src/lib/auth/account-mail.ts` / `.server.ts` | Account verification/reset email helpers | live | 5 / 1 prod importers | 0 / 1 deps | high |
| `src/lib/auth/account-pin.server.ts` | Personal account PIN verifier | live | 2 prod importers | 1 dep | high |
| `src/lib/auth/auth-schema-gate.ts` | Auth schema migration check | live | 1 prod importer | 0 deps | high |
| `src/lib/auth/email-password.ts` | Email/password validation | live | 2 prod importers | 0 deps | high |
| `src/lib/auth/gate-identity.server.ts` | Gate identity resolver | live | 3 prod importers | 1 dep | high |
| `src/lib/auth/gate-session.server.ts` | Gate session persistence | live | 1 prod importer | 2 deps | high |
| `src/lib/auth/gate-session-marker.ts` | Gate session cookie marker | live | 2 prod importers | 0 deps | high |
| `src/lib/auth/gates.tsx` | UI auth gate components | live | 2 prod importers | 4 deps | high |
| `src/lib/auth/login-providers.ts` | Login provider definitions | live | 3 prod importers | 0 deps | high |
| `src/lib/auth/owner-signup.ts` | Owner signup gate | live | 3 prod importers | 0 deps | high |
| `src/lib/auth/passkey-policy.ts` | Passkey policy rules | live | 4 prod importers | 0 deps | high |
| `src/lib/auth/pg-pool.ts` | Auth Postgres pool helper | live | 2 prod importers | 1 dep | high |
| `src/lib/auth/pglite-dialect.ts` | PGLite adapter for Better Auth | live | 1 prod importer | 0 deps | high |
| `src/lib/auth/popup-message.ts` | Popup postMessage types | live | 2 prod importers | 0 deps | high |
| `src/lib/auth/popup.server.ts` | OAuth popup handler (`GET /auth/popup`) | live (dynamic) | `vite.config.ts:113` (`authPopupPlugin`) | `popup-message.ts`, `server.ts` | high |
| `src/lib/auth/postgres-ssl.mjs` | Postgres TLS config helper | live | 3 prod importers | 0 deps | high |
| `src/lib/auth/preview.ts` | Preview auth mode check | live | 1 prod importer | 0 deps | high |
| `src/lib/auth/provider.tsx` | React auth context provider | live | 1 prod importer | 0 deps | high |
| `src/lib/auth/providers.ts` | Supported auth providers list | live | 3 prod importers | 0 deps | high |
| `src/lib/auth/runtime-origins.ts` | Allowed runtime origin list | live | 1 prod importer | 0 deps | high |
| `src/lib/auth/session-center.ts` | Session center display helpers | live | 1 prod importer | 0 deps | high |
| `src/lib/auth/session-identity.ts` | Session identity normalization | live | 1 prod importer | 0 deps | high |
| `src/lib/auth/session-state.ts` | Session state helpers | live | 2 prod importers | 1 dep | high |
| `src/lib/auth/session-user.ts` | Normalized session user shape | live | 4 prod importers | 0 deps | high |
| `src/lib/auth/sign-in-gate.ts` | Sign-in requirement check | live | 1 prod importer | 0 deps | high |
| `src/lib/auth/identity-continuity.ts` | Blocks fallback login when Supabase cookie presented | registered (test-only, Wave 3) | 0 (`identity-continuity.test.ts:3`) | none | high |

### C. Remaining Non-Live `src/lib/mind/` Modules (Full Directory Scan)

- **Barrels / type declarations (`0` prod importers, preserved as-is):** `connectors/index.ts`, `dashboard/index.ts`, `mcp-registry.ts`, `mcp/index.ts`, `media/cloud/index.ts`, `media/index.server.ts`, `media/storage/index.ts`, `pc-pairing/index.ts`, `talkinghead.d.ts`, `voice-cloning/index.ts`, `voice-live/index.ts`, `whisper-flow/index.ts` (12 files; Risk: low).
- **Dynamically loaded (LIVE, not orphaned):** `workspace-load.worker.ts` (loaded via `new Worker(new URL("./workspace-load.worker.ts", import.meta.url))` in `src/lib/mind/workspace-loader.ts:22`).
- **Registered auth RPC (Wave 3, keep inert until owner review):** `dashboard/require-dashboard-user.ts` (registered in `scripts/security/endpoint-inventory.json:2014`, asserted by `mobile-structure-wired.test.ts:33`; Risk: high).
- **Orphaned non-barrel helper:** `model-route-display.ts` (`resolveActiveModelDisplay`, 0 callers, 0 tests — `Uncertain` whether to replace inline label logic in `command-app.tsx:2054`; Risk: low).
- **Test-only helpers (registered via unit tests, 0 prod importers):** `adrian-agents.ts`, `agent-session.ts`, `chat-motion.ts`, `chat-spacing.ts`, `copy-feedback.ts`, `execution-gate.ts`, `fleet/assignment.ts`, `fleet/shared-memory.ts`, `hosted-db.ts`, `kimi/build-lifecycle.ts`, `kimi/hosted/resource-dispatch.server.ts`, `media/asset-lifecycle.ts`, `media/operations.server.ts`, `media/video-poll.ts`, `media/video-progress.ts`, `notion-recovery.ts`, `notion-test-fixture.ts`, `operation-scope.ts`, `pc-capability.ts`, `research-failure-action.ts`, `research-service.server.ts`, `schedule-worker.ts`, `selection-routing.ts`, `selection-sync.ts`, `speech.ts`, `voice/mic-probe.ts`, `voice/ollama-probe.ts`, `voice/one-voice.ts`, `voice/realtime.ts`, `voice/selected-route.ts`, `voice/transcript-routing.ts`, `workspace-metrics.ts` (32 files; Risk: low–medium; preserved untouched).

### D. `config/`, `skills/`, `scripts/`, Tests & `docs/`

| Area | Inventory Result | Status |
| --- | --- | --- |
| `config/initiative-execution.json` | Router config v1.0.0 (`load_order: 2`, flags, circuit breaker, overrides, memory cap, eval) | live (`persona-router.ts:1`) |
| `skills/*/SKILL.md` (89 dirs) | 85 pre-existing (`adrian-os-builder`, `chat-interface-redesign`, `chat-stage-fix`, `from-chat`, `gpt-explanation`, `local-model-runner`, 78 `local-ob-*`, `paste-to-skill`) + 4 persona skills (`base-persona`, `initiative`, `careful-coding`, `initiative-execution`) | live (`89/89` synced with `BUNDLED_SKILLS`, `0` SHA-256 mismatches) |
| `migrations/0042_router_classifications.sql` | Privacy-preserving hash-only classification table (RLS enabled, numbered after PR `#102` `0038`–`0041`) | registered (`scripts/migration-plan.test.mjs`, not yet applied to live prod DB) |
| `scripts/` (102 non-test scripts) | 66 referenced by `package.json`/workflows/`src/` (CI, auth-invariant, architecture, test shards, endpoint inventory, migrations); 36 standalone/single-ref diagnostic & manual scripts (incl. `eval-persona-router.mjs`, `live-tier-check.mjs`, `check-command-palette.mjs`, `check-composer-clearance.mjs`, `check-nav-drawer-dashboard.mjs`, `check-voice-mode.mjs`, `chip-sse-contract.mjs`, `css-parse-check.mjs`, `pairing/*`, `visual/*`, `voice/*`, `media/*`, `refresh-*.mjs`) | live / standalone manual (risk: low) |
| Test suites (642 files) | 592 in `src/`, 50 in `scripts/` — **642/642** discovered by `scripts/test-inventory.mjs` | live (`0` unregistered, `0` orphaned) |
| `docs/` | Prior reports & evidence: `docs/verification/endpoint-security.md`, `docs/audits/five-way/*`, `docs/rea/*`, `docs/hp-pairing/*`, `docs/voice/ERROR_CONTRACT.md`, `docs/decision-model-and-self-improving-skills-spec.md`, `docs/live-tier-check.md`, `docs/mcp-registry-contract.md`, `docs/xai-verification.md`, `docs/timeouts.md` | reference docs (live) |

---

## Phase 2 — Dependency Map Summary

| Module | Importers (Who Calls It) | Dependencies (What It Calls) | Primary Connection Line |
| --- | --- | --- | --- |
| `config/initiative-execution.json` | `src/lib/mind/persona-router.ts` | none (data) | `src/lib/mind/persona-router.ts:1` |
| `src/lib/mind/skill-catalog.generated.ts` | `skill-instructions.server.ts`, `persona-router.ts` | none (generated) | `src/lib/mind/persona-router.ts:3`, `src/lib/mind/skill-instructions.server.ts:5` |
| `src/lib/mind/persona-router.ts` | `prompt.ts`, `persona-router.server.ts`, `scripts/eval-persona-router.mjs` | `config/initiative-execution.json`, `conversation-context.ts`, `skill-catalog.generated.ts` | `src/lib/mind/prompt.ts:12` |
| `src/lib/mind/persona-router.server.ts` | `turn.server.ts` | `db.ts`, `persona-router.ts` | `src/lib/mind/turn.server.ts:36` |
| `src/lib/mind/prompt.ts` | `turn.server.ts`, `memory/skip.ts` | `model-consult.ts`, `persona-router.ts`, `personalities/index.ts`, `conversation-context.ts`, `media/*` | `src/lib/mind/turn.server.ts:35`, `src/lib/mind/memory/skip.ts:3` |
| `src/lib/mind/eve-operator.ts` | `model-consult.ts`, `voice-live/session-instructions.ts` | `app-location.ts`, `palette.ts` | `src/lib/mind/model-consult.ts:7`, `src/lib/mind/voice-live/session-instructions.ts:1` |
| `src/lib/auth/bearer.ts` | 64 API/lib handlers (incl. `turn.server.ts`, `voice/call.server.ts`) | none | `src/lib/mind/voice/call.server.ts:1` |
| `src/lib/mind/voice/call.server.ts` | `src/routes/api/mind/voice/call.ts` | `bearer.ts`, `request-body.ts`, `dispatch-attempt.ts`, `halt.server.ts`, `limits.ts`, `usage.server.ts` | `src/lib/mind/voice/call.server.ts:16` |
| `src/lib/auth/popup.server.ts` | `vite.config.ts` (`authPopupPlugin`) | `popup-message.ts`, `auth/server.ts` | `vite.config.ts:113` |
| `src/lib/mind/workspace-load.worker.ts` | `src/lib/mind/workspace-loader.ts` | worker runtime | `src/lib/mind/workspace-loader.ts:22` |
| `src/lib/mind/personas/index.ts` | 2 prod callers | `categories.ts`, `directory.ts`, `selection.ts` | `src/lib/mind/personas/index.ts:27` |
| `src/lib/mind/worker-heartbeat.server.ts` | **none before Wave 1** → Wave 1 connects `server.ts` and `dashboard/health.ts` | `db.ts`, `worker-health.ts`, `node:fs` | Wave 1 target (`src/lib/mind/server.ts:152`, `src/routes/api/mind/dashboard/health.ts:42`) |
