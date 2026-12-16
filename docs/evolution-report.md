# Evolution Report

Branch: `arena/53159b74-adrians-mind-command-os`
Base commit from `main`: `59a440ebfa19d787ad4097596b42da4ae0960801` (`0` commits behind `origin/main`)
Pre-evolution HEAD: `f82ced7`
Deliverables: `docs/integration-inventory.md`, `docs/evolution-plan.md`, `docs/evolution-report.md`

---

## Inventory Summary

Full module-by-module tables (including all 32 additional test-only `src/lib/mind/` helpers and all 46 standalone/single-ref scripts) live in [`docs/integration-inventory.md`](./integration-inventory.md).

| Surface | Count / Sync | Status | Risk |
| --- | --- | --- | --- |
| `src/lib/mind/` focus scan (persona, router, prompt, memory, skill, guards) | 83 modules (77 live incl. `worker-heartbeat.server.ts`, 5 test-only, 1 Wave 3 inert) | live / registered | low–high |
| `src/lib/mind/` remaining non-live static scan | 51 files (12 barrels/decl, 1 dynamic Web Worker live, 1 Wave 3 RPC, 37 test-only helpers — all 37 mapped to verified tests) | categorized | low–high |
| `src/lib/auth/` | 36 non-test modules (34 static live, `popup.server.ts` dynamic via `vite.config.ts:113`, `identity-continuity.ts` test-only Wave 3) | live / Wave 3 inert | high |
| `config/` | 1 file (`config/initiative-execution.json`) | live (`persona-router.ts:1`) | low |
| `skills/*/SKILL.md` vs `skill-catalog.generated.ts` | 89 / 89 synced (`0` missing, `0` SHA-256 mismatches, `0` extras) | live | medium |
| `migrations/` | `0001`–`0037` + `0042_router_classifications.sql` (unapplied to prod DB) | registered | high |
| `scripts/` | 102 non-test `.mjs`/`.js`/`.sh`/`.py` scripts (56 referenced by `package.json`/workflows/multiple files, 46 standalone or single-ref listed individually) | live / manual | low |
| Tests (`src/` + `scripts/`, no top-level `tests/`) | 644 on disk (`594` src, `50` scripts) — **644 / 644 registered** (`0` unregistered) | live | low |
| `docs/` | Prior audits, verification, REA, pairing, voice, contract docs | reference | low |

---

## Dependency Map Summary

- `config/initiative-execution.json` → `src/lib/mind/persona-router.ts:1`
- `src/lib/mind/skill-catalog.generated.ts` → `persona-router.ts:3`, `skill-instructions.server.ts:5`
- `src/lib/mind/persona-router.ts` → `src/lib/mind/prompt.ts:12`, `persona-router.server.ts`, `scripts/eval-persona-router.mjs`
- `src/lib/mind/persona-router.server.ts` → `src/lib/mind/turn.server.ts:36`
- `src/lib/mind/prompt.ts` → `src/lib/mind/turn.server.ts:35`, `src/lib/mind/memory/skip.ts:3`
- `src/lib/mind/eve-operator.ts` → `src/lib/mind/model-consult.ts:7`, `src/lib/mind/voice-live/session-instructions.ts:1`
- `src/lib/auth/bearer.ts` → 64 API/lib handlers (e.g., `src/lib/mind/voice/call.server.ts:1`)
- `src/lib/mind/voice/call.server.ts` → `dispatch-attempt.ts` (`reserveDispatchAttempt`, line `16`)
- `src/lib/auth/popup.server.ts` ← `vite.config.ts:113` (dynamic `ssrLoadModule`)
- `src/lib/mind/workspace-load.worker.ts` ← `src/lib/mind/workspace-loader.ts:22` (dynamic `new Worker`)
- `src/lib/mind/worker-heartbeat.server.ts` ← `src/lib/mind/server.ts:162`, `src/routes/api/mind/dashboard/health.ts:47`, `src/lib/mind/worker-heartbeat.server.test.ts`

---

## Evolution Plan & Wave Results

| Wave | Step | Connection / Fix | Commit | Result |
| --- | --- | --- | --- | --- |
| Docs | 0 | Initial inventory & evolution plan | `4f35b40` | Committed (`213` insertions, `0` deletions) |
| Wave 1 | 1.1 | `worker-heartbeat.server.ts` → `src/lib/mind/server.ts` (`workerHealth`) via `readWorkerStatusFile()` | `ca57cd6` | Passed (`1 file, +11/-7`; old read block kept under `@deprecated 2026-12-15`) |
| Wave 1 | 1.2 | `worker-heartbeat.server.ts` → `src/routes/api/mind/dashboard/health.ts` via `readWorkerStatusFile()` | `21bf1de` | Passed (`1 file, +8/-3`; old read block & import kept under `@deprecated 2026-12-15`; `interpretWorkerHealth(` preserved) |
| Report | 1.3 | Initial evolution report | `c2a3518` | Committed (`108` insertions, `0` deletions) |
| Tests | 1.4 | Unit tests closing last 2 `NO_TEST` modules (`worker-heartbeat.server.test.ts`, `model-route-display.test.ts`) | `b72e25b` | Passed (`2 files, +197`; `644/644` registered) |
| Docs | 1.5 | Reconciled 32 test-only helpers, 46 standalone scripts, 26 open PRs, warning/skip breakdowns | `b9e26df` | Committed (`3 files, +121/-45`) |
| Fix | 1.6 | Clamped `NaN`/`Infinity`/negative counters via `clampCounter()` in `writeWorkerHeartbeat` + `interpretWorkerHealth` round-trip test | `73b0e5d` | Passed (`2 files, +30/-10`; old lines kept under `@deprecated 2026-12-15`) |
| Fix | 1.7 | Resolved `scripts/css-parse-check.mjs` paths relative to repo root instead of `/workspace/mind-command-os-loop2` | `38183dc` | Passed (`1 file, +8/-2`; old lines kept under `@deprecated 2026-12-15`) |
| Lint | 1.8 | Cleaned `@typescript-eslint/no-unused-vars` in `scripts/` (owner-approved cleanup) | `86d28ef` | Passed (`4 files, +4/-39`) |
| Lint | 1.9 | Cleaned `@typescript-eslint/no-unused-vars` in `src/lib/` (owner-approved cleanup) | `09ce740` | Passed (`46 files, +26/-114`; `0` errors, `0` unused-vars in `src/lib/`) |
| Lint | 1.10 | Cleaned `@typescript-eslint/no-unused-vars` in `src/components/` excluding `command-app.tsx` | `d81d323` | Passed (`13 files, +18/-161`; `0` errors, `0` unused-vars) |
| Lint | 1.11 | Cleaned `@typescript-eslint/no-unused-vars` in `src/components/mind/command-app.tsx` | `7b1e4ba` | Passed (`1 file, +23/-136`; `0` errors, `0` unused-vars) |
| Fix | 1.12 | Aligned `c5-build.test.ts` slice marker to `searchConnectedNotion(` and restored `_safeTreePath` guard in `openclaw-local-bridge.mjs` | `635a4ef` | Passed (`2 files, +7/-2`; `8/8` tests green) |
| Wave 2 | — | Persona router, skill bundle, `turn.server.ts`, and `voice/call.server.ts` dispatch guard already connected in `e0b6e1f` / `f82ced7`; remaining helpers preserved inactive | — | No additional churn forced |
| Wave 3 | — | Verified `identity-continuity.ts` is already superseded by `verify.server.ts` + `session-resolution.ts`, and `src/routes/dashboard.tsx` is intentionally public read-only; kept both + financial/dispatch modules unchanged per owner decision | — | Preserved inert |

---

## Verification Numbers (final at `635a4ef`)

| Check | Before Evolution (`f82ced7`) | Final (`635a4ef`) |
| --- | --- | --- |
| Source test suite — Shard 0 | 801 / 801 | **893 passed, 0 failed, 0 skipped** |
| Source test suite — Shard 1 | 746 / 747 (1 skip) | **737 passed, 0 failed, 1 skipped** *(verified at `7b1e4ba`; `635a4ef` only touched Shard 0/2 files)* |
| Source test suite — Shard 2 | 816 / 816 | **760 passed, 0 failed, 0 skipped** |
| Source test suite — Shard 3 | 918 / 918 | **896 passed, 0 failed, 0 skipped** *(verified at `7b1e4ba`; `635a4ef` only touched Shard 0/2 files)* |
| Source test suite total (4 shards) | 3,281 / 3,282 (0 fail, 1 skip) | **3,286 passed, 0 failed, 1 skipped** |
| Script test suite (`node scripts/run-tests.mjs --scripts`) | 359 / 364 (0 fail, 5 skip) | **359 passed, 0 failed, 5 skipped** |
| Standalone checks (`eval-persona-router.mjs`, `css-parse-check.mjs`, `chip-sse-contract.mjs`) | eval `5/5` | **eval `5/5` (`circuitBreakerFailClosed: true`), CSS brace/postcss/lightningcss OK, chip-SSE `5/5`** (`38183dc`) |
| ESLint — full repo (`npx eslint .`) | 0 errors, 295 warnings *(branch base `59a440e`: 199 errors, 383 warnings)* | **0 errors, 99 warnings** (`196` unused-vars removed under `src/` + `scripts/`) |
| TypeScript (`npm run typecheck`) | exit `0` | **exit `0`** |
| Auth invariant (`npm run check:auth`) | `sign-in on` | **`sign-in on`** (exit `0`) |
| Architecture (`npm run check:architecture`) | `ok: true`, **0 violations**, 2 signals | **`ok: true`, 0 violations, 2 signals** |
| Production build (`npm run build`) | exit `0` (`2.48s`) | **exit `0`** (`2.26s`) |
| Live dev server (`127.0.0.1:8080`) | `/kimi/ide` `200`, `/voice/call` `403`/`401`, `/skills` `200` (`89`) | `/` `200`, `/api/mind/kimi/ide` `200`, `/api/mind/skills` `200` (`89` skills), `/api/mind/dashboard/health` `401`, `POST /api/mind/voice/call` `400` (empty body) / `403` (cross-site) |
| Deleted files (`git diff --name-status 59a440e..HEAD \| grep '^D'`) | `0` | **`0`** (`ZERO_DELETED_FILES`) |

### Exact Breakdown of Skipped Tests (`6` total — all environment-gated)

- **Source Shard 1 (`1` skip):** Handy live detection (`Requires explicit MIND_TEST_HANDY_LIVE=1 and a local audio fixture`).
- **Script tests (`5` skips):** `4` checks for gitignored `.grok/skills/og` (absent in worktree) and `1` isolated Chromium capture test (no Chromium/Playwright in sandbox).

### Exact Breakdown of Remaining ESLint Warnings (`99` total, down from `295`)

- `@typescript-eslint/no-unused-vars`: **`4`** (all outside `src/` + `scripts/`: `desktop/engines/local-model-runner.mjs` ×2, `proof/provider-switch-proof.mjs` ×1, `public/apps/social/app.js` ×1)
- `react-hooks/exhaustive-deps`: **`70`** (behavior-sensitive hook deps, preserved untouched)
- `react-refresh/only-export-components`: **`25`** (preserved untouched)

---

## Rolled Back

_None._ No wave or fix commit broke tests, ESLint, typecheck, auth invariant, architecture checks, or production build.

---

## Preserved But Inactive

- `src/lib/mind/three-tier-router.ts` — test-only (`three-tier-router.test.ts:13`); awaits local Tier-1/Tier-2 daemon runtime (`127.0.0.1:9400`).
- `src/lib/mind/persona-select-action.ts` — test-only (`persona-select-action.test.ts:14`, text-checked by `integration-persona-explore.test.ts:54`); `persona-directory.tsx` already emits honest retry banners via `emitFailure("persona", mountFailure(...))`.
- `src/lib/mind/skill-preferences.ts` — test-only (`c1-research-skills.test.ts:12`); superseded server-side by revision-locked `skill-instructions.server.ts`.
- `src/lib/mind/skill-refresh.ts` — test-only (`handy-dictation.test.ts:5`); `command-app.tsx:8959` drives refresh directly via `setSkillRefreshNonce`.
- `src/lib/mind/model-route-display.ts` — test-only (`model-route-display.test.ts`); formatted `"Grok · "` / Orchestrator labels differ from current `command-app.tsx:2054` UI copy.
- `src/lib/mind/memory/index.ts` & 12 barrel/declaration files — re-export modules already imported directly.
- `scripts/schedule-worker.mjs` — explicitly local-only (`hosted: false`); intentionally does not call `writeWorkerHeartbeat()`.
- 32 additional test-only helpers listed individually in `docs/integration-inventory.md` Section C (preserved untouched).

---

## Human Review Required

Blocked strictly on explicit owner approval or external environment access:

- **Auth (Wave 3):** `src/lib/auth/identity-continuity.ts` (Supabase fallback-login guard, test-only), `src/lib/mind/dashboard/require-dashboard-user.ts` (registered RPC gate in `endpoint-inventory.json:2014`).
- **Database rollout:** `migrations/0042_router_classifications.sql` (hash-only classification log, RLS enabled; numbered after PR `#102`'s `0038`–`0041`; not yet applied to production DB). Pre-existing duplicate legacy migration prefixes (`0017` `×3`, `0018` `×4`, `0019` `×3`, `0020` `×3`, `0021` `×2`) and skipped prefixes (`0012`, `0014`, `0038`–`0041`) remain untouched.
- **Payments / Spending / Financial Policy:** `src/lib/mind/financial-policy.server.ts`, `src/lib/mind/dispatch-attempt.ts`, `src/lib/mind/voice/call.server.ts` (live; untouched in the evolution pass).
- **KYC / Compliance / Trading Execution:** No separate unactivated KYC or live trading-execution modules found in scanned directories; any future additions remain gated.
- **External / Repo-Level Items:** `52` Dependabot alerts on default branch (`1 critical, 15 high, 26 moderate, 10 low`; API returned `403`), **`26` open PRs (`#2`–`#124`, `11` drafts)**, **`1` open issue (`#48`)**, dual lockfiles (`package-lock.json` + `pnpm-lock.yaml`), `295` pre-existing ESLint warnings (breakdown above), `worker-health.ts` intentionally keeping `{ localOnly: true, hosted: false }` (`worker-loop.test.ts:33`), and sandbox-absent checks (live paid-LLM key, Chromium/Playwright, Handy live audio, `.grok/skills/og`, production Neon/Vercel `.env`).

---

## Cycles 3–13 System Evolution & Production Consolidation (Branch `arena/53159b74-adrians-mind-command-os`, PR `#134`)

Developed cleanly on branch while `main` (`b9471ae53a43b9d3217cd830ea86cb8250a72303`, PR `#133`) remains stable for Manus production promotion.

- **Cycle 3 — API Defense-in-Depth Hardening (`excellence-cycle3.test.ts`):**
  - `src/lib/mind/pairing/pairing.server.ts`: added `cache-control: no-store` and `x-content-type-options: nosniff` on all JSON responses.
  - `src/lib/auth/popup.server.ts`: unified `done=1` token HTML through `completionResponse()` and enforced `no-store`, `pragma: no-cache`, `nosniff`, and `referrer-policy: no-referrer` on HTML plus `no-store` + `nosniff` on `400` responses.
  - Added `x-content-type-options: nosniff` across all 13 remaining authenticated delegated API handlers (including JSON and all 5 SSE branches of `turn.server.ts` and video download in `imagine-http.ts`).
- **Cycle 4 — OS Shell, Omnibar V3, Frontier & Nexus UX (`os-wave-evolution.test.ts`):**
  - `os-shell-events.ts` + `os-shell-rail.tsx`: added live `OS_THEME_EVENT` cross-component sync, fixed `formatUtcClock()` to format actual UTC (`timeZone: "UTC"`), and added `G`-chord shortcut tooltips (`G C`, `G N`, `G F`, `G M`, `G R`, `G P`, `G E`).
  - `os-command-palette.tsx`: added all 7 missing Frontier tabs (`11/11` jumpable via `⌘K`), `/personas` (`G P`), multi-token + subsequence fuzzy ranking (`scorePaletteMatch`), `Home`/`End` navigation, and `aria-activedescendant`.
  - `frontier-observatory.tsx`: added `?tab=<id>` URL deep-linking with `popstate` sync, WAI-ARIA roving `tabIndex` + arrow/Home/End focus movement, and secret-free `Export JSON` snapshot download.
  - `nexus-time-scrubber.tsx`: added keyboard replay controls (`Space`, `ArrowLeft`/`ArrowRight`, `Home`/`End`) and active event title readout.
- **Cycle 5 — Living Secondary OS Surfaces (`os-cycle5-surfaces.test.ts`):**
  - `src/routes/research.tsx`: added local custom reference creation (`https://`/`http://` validated, persisted in `localStorage`, removable), MD/JSON reading pack export, and `/` search shortcut (`Escape` clears).
  - `src/components/mind/memory-manager.tsx`: added active/scope/conflict stats strip, MD/JSON export, and `/` search shortcut.
  - `src/components/mind/persona-directory.tsx`: added `/` search shortcut, Clear button, and live `Showing X of Y` count.
- **Cycle 6 — Frontier & Scientific Spine Evolution (`os-cycle6-frontier.test.ts`):**
  - `frontier-workflow-dag.tsx`: added one-click `Test Unapproved Send` attack preset and JSON pipeline+verdict export.
  - `frontier-arena-panel.tsx`: added custom model add/remove, `< 2` score validation warning, and JSON export.
  - `frontier-sovereignty-panel.tsx`: added `speechSynthesis.cancel()` unmount cleanup and Markdown Daily Brief export.
  - `nexus-science-strip.tsx`: wired Observatory link directly to the `science` tab.
- **Cycle 7 — Global Resilience, Contrast & Motion (`os-cycle7-resilience.test.ts`):**
  - `os-network-banner.tsx` mounted in `__root.tsx`: event-driven offline/reconnect banner (zero polling), plus `Retry page` button on `errorComponent`.
  - `os-design-tokens.css`: wired previously unstyled `html[data-adrian-contrast="high"]` and `html[data-adrian-motion="reduce"]` toggles plus additional `daylight` overrides (`.text-red-300`, `.via-slate-900/60`).
  - `nexus-minimap.tsx`: made center hub an accessible `Return to Nexus overview` button with `data-current` indicator.
- **Cycle 8 — Voice/MCP/Kimi Header Closure, Persistent A11y & 11/11 WAI-ARIA Tabs (`os-cycle8-a11y-security.test.ts`):**
  - Security audit verified CSRF `decideFetchSite` in `turn.server.ts`, `no-store`+`nosniff` in `session-http.ts`, and `AbortSignal.timeout` across all voice callers (`stt.ts`, `tts-call.ts`, `provider-fallback.ts`, `whisper-flow/provider.ts`, `voice-cloning/*`).
  - Closed the remaining 12 `no-store` server handlers missing `x-content-type-options: nosniff` (`voice/{http,call}.server.ts`, `limits.ts`, `mcp/builtin-server.ts`, `relay.ts`, `kimi/{account-workspace,acp.server,hosted-files.server,managed-inference.server,hosted/coding-search-bridge.server}.ts`, both SSE streams in `provider-response.ts`, and `turn-recovery.ts`).
  - `os-shell-events.ts` + `os-command-palette.tsx`: persisted `adrian:os-contrast` & `adrian:os-motion` with mount hydration, added `Copy Current Page URL` and `Clear Recent Palette History` actions, and clarified `/personas` redirect subtitle.
  - `frontier-observatory.tsx`: linked all `11/11` Frontier tabs via `aria-controls` + `id` + `aria-labelledby` `role="tabpanel"` wrappers (6 previously unwrapped).
- **Cycle 9 — Direct API Route Header Contract (`src/lib/mind/api-headers-contract.test.ts`):**
  - Audited every direct `new Response`/`Response.json` route under `src/routes/api/**` (excluding `desktop-update.ts` intentional CORS update feed) and locked `no-store` + `x-content-type-options: nosniff` in an automated contract test.
- **Cycle 10 — Deep Frontier Panels & Graph SVG (`os-cycle10-frontier-deep.test.ts`):**
  - Removed duplicate nested `role="tabpanel"` wrappers across all 6 child Frontier panels (`arena`, `phase2`, `phase3`, `science`, `sovereignty`, `workflow-dag`) so exactly 11 tabpanels exist.
  - `frontier-phase2-panels.tsx`: added Blueprint JSON export (`adrians-mind-blueprint/v1`), Copy Markdown steps, `role="status"` copy confirmation, and human-readable node labels in Shortest Causal Path.
  - `frontier-phase3-panels.tsx`: added secret/passphrase-free Lab Report JSON export (`adrians-mind-lab-report/v1`), `type="search"` + Clear button, and `autoComplete="new-password"`.
  - `frontier-science-panels.tsx`: added Scientific Spine JSON export (`adrians-mind-science-spine/v1`).
  - `frontier-graph-svg.tsx`: added zoom controls (`−`, `100%`, `+`, `Reset`), `aria-pressed` node state, and honest `+N more omitted` indicator when >27 nodes exist.
- **Cycle 11 — Command Nexus Drawers & OS Shortcuts Dialog (`os-cycle11-nexus-shell.test.ts`):**
  - `os-shell-rail.tsx`: added global `?` Keyboard Shortcuts modal (rail trigger button + keyboard `?` / `Escape`).
  - `nexus-causal-drawer.tsx`: added `Escape` close, JSON export (`adrians-mind-causal-replay/v1`), and direct link to Frontier `science` tab.
  - `nexus-inspector-drawer.tsx`: added `Escape` close and `Copy JSON` node metadata button.
  - `nexus-pulse-ribbon.tsx`: added descriptive `role="img"` evidence composition label.
- **Cycle 12 — Pure Frontier Intelligence Engine Hardening (`cycle12-edge-cases.test.ts`):**
  - `brain-export.ts`: fail-closed validation of `algorithm`, `iterations` (`210_000`), and passphrase length on decrypt.
  - `hybrid-retrieval.ts`: `MAX_DUPLICATE_SCAN = 250` cap, empty-map filtering, and deterministic tie-breaker sorting.
  - `contradiction-detector.ts`: `MAX_CONTRADICTION_SCAN = 200` cap, bounded `limit`, and deterministic `sharedTerms` sort.
  - `signal-feedback.ts`: prototype-safe `sanitizeFeedbackRecords()` on `localStorage` load plus `Object.create(null)` / `Object.hasOwn` guards in `applySignalFeedback()`.
- **Cycle 13 — Production Consolidation for One-Shot Release (`receipts-cycle13.test.ts`, `docs/manus-one-shot-release.md`):**
  - Merged latest `origin/main` (`e72f067`, including PR `#135` stale-session login fix) cleanly with zero conflicts.
  - `src/components/mind/eve-workbench.tsx`: folded in PR `#107` client fix (using `useCurrentUser()`, skipping `/api/mind/receipts` when signed out, `credentials: "include"`, `cache: "no-store"`, clearing state on owner change) without modifying locked `command-app.tsx`.
  - `src/lib/mind/workspace-nav.ts` + `src/lib/intent/catalog.ts`: folded in PR `#108` (`Research website` label and reserved bare `"research"` alias for the in-app Research workspace).
  - Authored `docs/manus-one-shot-release.md` mapping every open PR (`#2`–`#136`), lockfile audit findings (`npm audit` = `0`), and a 3-step Manus production promotion sequence.
