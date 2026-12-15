# Adrian's Mind OS — Intelligence Frontier Programme (Phase 1 & Phase 2)

**Date:** 2026-12-15  
**Branch:** `arena/53159b74-adrians-mind-command-os`  
**Scope:** Frontier Phase 1 (`c08b677..6177a3c`, 11 commits) + Phase A hardening (`5cb8bec`, `0d40568`) + Frontier Phase 2 & `/frontier` navigation integration  
**Live Route (dev server):** `/frontier` (`HTTP 200`, isolated client chunk `66.24 kB` / `19.69 kB` gzip; sidebar link `data-testid="nav-route-frontier"`)

## 1. Honest Design Distinction

Everything built across Phase 1 and Phase 2 is **deterministic, local, pure, browser-safe ESM, and strictly read-only**:
- **Zero `node:*` imports** in production modules (`src/lib/mind/frontier/*.ts`).
- **Zero live workspace mutation** (`mutatedLiveWorkspace: false`, `dryRunOnly: true`, `spoken: false`).
- **Zero fabricated external states or fake LLM consensus** — every engine declares its exact identifier (`deterministic-*-v1`), hides `temporary` chats by default, redacts secret patterns via `redactSecrets` from `src/lib/mind/frontier-2031.ts`, and reports `confidence: "insufficient_data"` when `< 3` actual token receipts exist.
- **Reuses existing repo authority rather than duplicating it:**
  - `effectiveContextPolicy` (`src/lib/mind/memory/context-policy.ts`)
  - `redactSecrets` & `simulatePolicy` (`src/lib/mind/frontier-2031.ts`)
  - `learnedWorkflows` (`src/lib/mind/workflow-skills.ts`)
  - `FLEET_TOOLS` (`src/lib/mind/fleet.ts`)
  - `useCurrentUserState` & `useMindWorkspace` (mirrors `src/routes/memory.tsx` account isolation)

## 2. What Already Existed vs Built & Tested vs Next Horizon (25 Areas)

| # | Area | Already Existed in Repo | Built & Tested (`TESTED`) | Next Horizon / External (`PLANNED` / `BLOCKED`) |
| --- | --- | --- | --- | --- |
| 1 | Knowledge Graph | `dashboard/notion-graph-core.ts` (Notion pages only) | `knowledge-graph.ts` + `knowledge-graph-analysis.ts`: 10 entity kinds, 13 edge kinds, BFS neighborhood, shortest causal path (`allowedEdgeKinds`), connected components, orphans, cross-project bridges, interactive Shortest-Path UI (`FrontierShortestPathTool`) | Persistent SQL edge index + semantic vector embeddings |
| 2 | Digital Twin | `frontier-2031.ts:simulatePolicy` (boolean refusal) | `digital-twin.ts`: 1–168h discrete-event simulator, 9 interventions, overlap/backpressure & halt modeling, observed-only token projection, baseline-vs-counterfactual diff | Sandboxed shadow-worker replay of tool plans |
| 3 | Predictive Intelligence | None | `predictive-intelligence.ts`: 7 signal categories (schedule drift, failure clusters, stale approvals, recovery backlog, observed cost velocity, overdue memories, cross-project/workflow reuse) | Time-series anomaly models across persisted history |
| 4 | Collective Agent Intelligence | `model-consult.ts` (on-demand helper consults) | `knowledge-graph.ts` tracks `delegates_to` trees; `decision-council.ts` runs 5 deterministic lenses | Opt-in multi-model adversarial synthesis (budget-gated) |
| 5 | Institutional Memory | `memory/relevant.ts`, `fleet/shared-memory.ts`, `versions[]`, `supersedesIds` | Linked `supersedes`/`derived_from` edges, overdue `reviewAt` hygiene signals, `memory_revision` timeline entries, **Phase 2:** `decision-memory.ts` + copy-to-memory button (`DecisionMemoryCopyButton`) | Direct owner-confirmed write-through into `Workspace.memories` |
| 6 | Autonomous Opportunity Discovery | None | Ranked opportunity leaderboard with `evidenceIds[]` & `recommendedAction` | Background scheduled scans emitting inbox digests |
| 7 | Personal AI Command Centre | `command-app.tsx`, `/dashboard` (`agent-command-center.tsx`) | Additive `/frontier` Observatory route + sidebar `<Link to="/frontier" data-testid="nav-route-frontier">` next to `/research` | Unified dashboard widget card |
| 8 | Cross-Project Intelligence | None | Lexical concept-overlap bridges (`>= 2` shared terms) across projects, docs, and memories | Cross-project template extraction & semantic similarity |
| 9 | AI Research Observatory | `research-reports.ts`, `research-service.server.ts` | Preserved untouched | Periodic model/tool benchmark feeds |
| 10 | Agent Marketplace | `persona-directory.tsx`, `plugin-catalog.ts` | Preserved untouched (`frontier-2031.ts` marks external marketplace `missing`) | Signed third-party manifest verification + sandboxed installs |
| 11 | Workflow Generator | `workflow-skills.ts:learnedWorkflows` (1–2 step sequences) | Reused in `predictive-intelligence.ts` + **Phase 2:** `workflow-blueprint.ts` + `FrontierBlueprintPanel` (NL → DAG over registered `FLEET_TOOLS` only, dry-run through Twin & Council) | One-click owner-approved creation as paused Fleet draft |
| 12 | Personal Knowledge Importer | `knowledge-index.ts`, `pdf-text.ts`, `files-read.ts` | Indexes imported docs/revisions into graph & timeline | Multi-format bulk ingestion pipelines |
| 13 | Multimodal Intelligence | `media/*`, `image-analyze.ts`, `voice/*` | Preserved untouched | Cross-modal timeline indexing (image/audio metadata) |
| 14 | Natural Language System Builder | `build-workspace.tsx`, `kimi/*` | Preserved untouched | Spec-to-twin dry-run plan preview before code edits |
| 15 | Agent Marketplace Economics | `financial-policy.ts`, `usage-ledger.ts` | Preserved untouched (no billing/payment execution) | Owner-approved external billing provider integration |
| 16 | Initiative Engine 2.0 | None | Proactive ranked local signal engine (read-only) | Permissioned background digest with explicit accept/dismiss |
| 17 | Multi-Perspective Decision Engine | None | `decision-council.ts`: 5 independent lenses (`financial`, `technical`, `operational`, `security`, `experience`), dissent/tension matrix, hard constitutional veto | Optional LLM critique round attached to each lens |
| 18 | Long-Term Goal Intelligence | `project.tasks[]` with `dependsOn[]` | `analyzeProjectGoalHealth`: completion %, blocked tasks, DAG critical-path depth, 3-color DFS dependency cycle detection | Milestone forecasting tied to observed task velocity |
| 19 | Self-Directed Learning | `workflow-skills.ts` | Surfaces candidates from recurring patterns; never self-modifies instructions | Human-reviewed knowledge gap queue |
| 20 | Opportunity Scoring Engine | None | `scoreOpportunity`: finite-guarded weighted `value / feasibility / urgency / confidence / risk → composite` | Calibrated weights from owner accept/dismiss feedback |
| 21 | Next-Generation Interface | `/dashboard`, `command-app.tsx` | `/frontier` Observatory with 6 accessible tabs (`role="tablist"`), dark OS instrument aesthetic | Full Playwright/WebKit visual sweep across viewports |
| 22 | Visual Intelligence Dashboard | `/dashboard` | Interactive SVG radial neighborhood & bridge map (`frontier-graph-svg.tsx`) + shortest causal path tracer + 14-day cadence sparkline | Force-directed clustering for `> 100` node graphs |
| 23 | Voice-First Command Centre | `voice/*`, `voice-live/*`, `speak-panel.tsx` | **Phase 2:** `voice-brief.ts` + `FrontierBriefBanner` (secret-redacted spoken brief ready to read aloud; never fakes playback) | Direct TTS button wired to active voice provider |
| 24 | Personalised Operating Environment | `interface-preferences.ts`, `account-preferences.ts` | Preserved untouched | Context-adaptive default `/frontier` tab selection |
| 25 | Universal Activity Timeline | `tools-timeline.ts` (single turn tool events only) | `activity-timeline.ts`: unifies 9 workspace record kinds, search/issue/kind/date filters, `causalKey` chain grouping, 14-day cadence buckets | Virtualized list + server-paginated SQL receipts view |

## 3. Delivered Commits (Frontier Phase 1, Phase A Hardening, Frontier Phase 2)

| Commit | Files | What It Delivers |
| --- | --- | --- |
| `2f27c8a` | `src/lib/mind/frontier/knowledge-graph-analysis.ts` | Concept extraction, cross-project bridges, component/degree finalization, BFS `traceNeighborhood`, `findShortestPath` with `allowedEdgeKinds` |
| `d22369c` | `src/lib/mind/frontier/knowledge-graph.ts`, `knowledge-graph.test.ts` | Unified 10-kind workspace knowledge graph builder, privacy exclusions, secret redaction, orphan detector |
| `48506c1` | `src/lib/mind/frontier/digital-twin.ts`, `digital-twin.test.ts` | Read-only discrete-event Digital Twin & counterfactual simulator (9 interventions) |
| `c3b5809` | `src/lib/mind/frontier/predictive-intelligence.ts`, `predictive-intelligence.test.ts` | Predictive anomaly/opportunity signals, weighted scoring, `learnedWorkflows` reuse, 3-color DFS task cycle detector |
| `3f8cde7` | `src/lib/mind/frontier/decision-council.ts` | 5-lens deterministic Decision Council with tension matrix and hard constitutional veto |
| `2d5977a` | `src/lib/mind/frontier/activity-timeline.ts`, `index.ts`, `decision-and-timeline.test.ts` | Universal Activity Timeline, causal chain grouping, cadence buckets, unified `analyzeWorkspaceFrontier` facade |
| `7fb3afc` | `digital-twin.ts`, `digital-twin.test.ts`, `knowledge-graph.test.ts` | Strict `ScheduleJob` typing across virtual & test schedule literals |
| `c194898` | `frontier-graph-svg.tsx`, `frontier-panels.tsx` | Keyboard-accessible radial SVG graph view and summary/twin cards |
| `775e3b9` | `frontier-observatory.tsx` | 5-tab interactive Frontier Observatory UI |
| `5cebc10` | `src/routes/frontier.tsx`, `src/routeTree.gen.ts` | Authenticated, account-isolated, lazy-loaded `/frontier` route (`+21` lines in generated route tree) |
| `6177a3c` | `docs/frontier-intelligence-programme.md` | Initial Phase 1 programme ledger (commit count corrected here from 8 to 11 for `c08b677..6177a3c`) |
| `5cb8bec` | `13` files under `src/routes/api/mind/` | Enforced route-level `x-content-type-options: nosniff` (`0/88` inline API routes missing `nosniff` or `no-store`) |
| `0d40568` | `pairing/actions.ts`, `pairing/handshake.ts`, `orchestrator.ts` | Fixed P1 fail-open `NaN` expiry/timestamp bypasses (`!Number.isFinite(...)` guards) |
| `98ba82a` | `workflow-blueprint.ts`, `voice-brief.ts`, `decision-memory.ts`, `index.ts`, `phase2.test.ts` | Frontier Phase 2 pure engines + `NaN` confirmation-grant regression test |
| Phase 2 UI | `frontier-phase2-panels.tsx`, `frontier-observatory.tsx`, `command-app.tsx`, this doc | Executive Voice Brief banner, Blueprint Generator tab, Shortest-Path Causal Tracer, Decision Memory copy button, and sidebar `<Link to="/frontier">` |

## 4. Verification Evidence (`TESTED`)

- **Frontier Phase 1 + Phase 2 unit tests (`src/lib/mind/frontier/*.test.ts`):** **`11/11` pass** (`1.22s`)
- **Pairing + orchestrator regression tests (`orchestrator.test.ts`, `pairing/*.test.ts`):** **`39/39` pass** (`1.52s`)
- **Inline API route headers:** **`88/88`** inline routes emit both `cache-control: no-store` and `x-content-type-options: nosniff` (live `curl -I http://127.0.0.1:8080/api/mind/skills` confirmed `200`, `no-store`, `nosniff`)
- **ESLint (all Frontier TS/TSX + hardened pairing/orchestrator/API routes):** **`0` errors, `0` warnings**
- **TypeScript (`npm run typecheck`, solo):** exit **`0`**
- **Production build (`npm run build`):** exit **`0`**
  - Isolated lazy client chunk: `frontier-ByGqr8wa.js` **`66.24 kB`** (`19.69 kB` gzip)
  - Shared chunk: `frontier-2031-BLC2OVYG.js` **`7.45 kB`** (`2.37 kB` gzip)
  - Main chunk `routes-ixzKDxsm.js`: **`1,461.06 kB`** (`414.50 kB` gzip) — **`-6.61 kB` smaller** than pre-Frontier baseline (`1,467.67 kB`)
- **Architecture check (`node scripts/frontend-architecture.mjs`):** `violations: []`
- **Auth invariant (`npm run check:auth`):** `[auth-invariant] dev and build agree: sign-in on`
- **Endpoint inventory (`node --test scripts/security/endpoint-inventory.test.mjs`):** **`4/4` pass**
- **Live dev server:** `/frontier` `HTTP 200` (`<title>Adrian&#x27;s Mind · Frontier Intelligence</title>`), `/` `HTTP 200`

## 5. Honest Cycle 2 Backlog & External Blockers

- **`C2-01` (`BLOCKED` externally):** Live prod DB migration check (`0037` status + apply `0042_router_classifications.sql`) requires production DB access.
- **`C2-03` (diagnosed, deferred safely):** `rolldown:vite-resolve` client-bundle warnings for `node:*`/`pg`/`pglite` originate from dynamic `await import("../connectors/store")` inside TanStack Start `createServerFn` handler bodies (`src/lib/mind/dashboard/owner-connections.ts:11`, `src/lib/mind/notion-workspaces.ts:16`, `src/lib/mind/github-turn.ts:43`) and `src/lib/auth/server.ts:38` imported by dashboard/command components. Moving those handler bodies into `.server.ts` modules is a clean Cycle 2 refactor.
- **`C2-04`:** Incremental decomposition of `src/components/mind/command-app.tsx` (`10,151` lines).
- **`C2-05` (`BLOCKED` / external):** `52` Dependabot vulnerabilities reported by GitHub on push (`1` critical, `15` high, `26` moderate, `10` low) and `2` failing Dependabot updater runs on `main` (`ws`, `cross-spawn`).
- **`C2-06`:** `99` pre-existing repo-wide ESLint warnings (zero in Frontier or modified Phase A files).
- **`C2-07`:** `src/routes/api/mind/build/providers.ts` and `src/routes/api/mind/kimi/providers.ts` are byte-identical except for their route path string (intentional dual-endpoint alias kept for backward compatibility).
- **Sandbox limitation:** Chromium/Playwright/WebKit are absent locally; CI provides browser-matrix checks on the PR.

## 6. Phase 3 — Dashboard Visual Evolution & Full 30-Item Execution Ledger

**Commits (on top of merged PR #126 `eeeea82`):** `365a412`, `36c2530`, `5a4dc1e`

| Item | Status | Exact Deliverable / Honest External Dependency |
| --- | --- | --- |
| #1 Blueprint → Paused Fleet Draft | `TESTED` | `FrontierBlueprintPanel` saves generated DAGs into `ws.schedules` via `addSchedule` + `setScheduleEnabled(..., false)` |
| #2 Decision Memory Commit | `TESTED` | `DecisionMemoryCopyButton` writes owner-approved institutional memory notes via `addMemory` |
| #3 One-Click Speak Brief | `TESTED` | `FrontierBriefBanner` uses browser `window.speechSynthesis` (honestly labeled `"Browser Speech"`, cleans up on unmount) |
| #4 Persistent SQL Intelligence Index | `SCHEMA_READY` | Added idempotent `migrations/0043_frontier_intelligence_index.sql` (`frontier_graph_edges`, `frontier_signal_feedback`, `frontier_eval_runs` with RLS); runtime DB writes follow prod migration |
| #5 Live Prod Migration `0042` / `0037` | `BLOCKED` | Requires production DB access / credentials |
| #6 Hybrid Retrieval & Duplicates | `TESTED` | `hybrid-retrieval.ts` (`rankHybridDocuments` BM25 + char-trigram + optional vector fusion, `findNearDuplicateMemories`); honestly reports `embeddingActive: false` when no embeddings are supplied |
| #7 Multi-Model LLM Decision Council | `PLANNED` | Needs live owner API keys & budget authorization; deterministic 5-lens council + constitutional veto remain active |
| #8 Golden-Prompt Eval Harness | `TESTED` | `eval-harness.ts` (`runGoldenEvalSuite`) + interactive Intelligence Lab runner |
| #9 Closed-Loop Signal Feedback | `TESTED` | `signal-feedback.ts` + owner-scoped `Accept / Snooze 7d / Dismiss / Reset` controls in Signals & Goals |
| #10 Scheduled Background Digests | `PLANNED` | Next step: invoke `predictive-intelligence.ts` + `voice-brief.ts` inside `schedule-worker.mjs` |
| #11 Spec → Twin → Diff → PR | `PLANNED` | Next step: wire `build-workspace.tsx` through `simulateWorkspaceTwin` before PR creation |
| #12 Contradiction Detector | `TESTED` | `contradiction-detector.ts` scans active `memories` & `LocalFile.text` for opposite-polarity conflicts |
| #13 Velocity Milestone Forecasting | `TESTED` | `goal-forecast.ts` projects 14-day ETA ranges only when `>= 2` tasks completed in window |
| #14 Dashboard & Frontier Visual Evolution | `TESTED` | Evolved `nexus.css` (atmospheric nebula gradient, glassmorphic panels, animated beacon pulse, `prefers-reduced-motion`, lifted KPI & record cards), `frontier-panels.tsx`, and shared `OsShellRail` (`os-shell-rail.tsx` / `os-shell-rail.css`) on `/dashboard` & `/frontier` |
| #15 Cross-Modal Memory Indexing | `PLANNED` | Requires media caption/transcript ingestion pipeline |
| #16 Decompose `command-app.tsx` | `DEFERRED` | `10,150`-line refactor preserved untouched for safe incremental PRs |
| #17 `C2-03` `.server.ts` Split | `DEFERRED` | Root-caused to `createServerFn` dynamic imports; scheduled as focused refactor |
| #18 Full Offline-First PWA & Sync Outbox | `PLANNED` | Separate service-worker app-shell & IndexedDB queue PR |
| #19 Universal `Cmd+K` Entity Launcher | `PLANNED` | Extend existing `cmdk` palette across Frontier Graph nodes |
| #20 Unified Cross-Route OS Shell | `PARTIAL_SHIPPED` | Shared `OsShellRail` mounted across `/dashboard` & `/frontier`; ready to adopt on remaining routes |
| #21 `52` Dependabot Vulns (`package-lock.json` / `pnpm-lock.yaml`) | `BLOCKED` | Sandbox installed `--no-package-lock` (`npm audit` reports `0` against transient tree); triage advisories directly in GitHub Dependabot PRs |
| #22 Regex Escaping Hardening | `TESTED` | Escaped dynamic env-var names in `src/lib/mind/media/xai-key.ts` and `src/lib/mind/owner-keys.server.ts` |
| #23 Structured End-to-End Observability | `PLANNED` | External OTel/Sentry collector + correlation header propagation |
| #24 Encrypted Full-Brain Backup & Restore Drill | `TESTED` | `brain-export.ts` (Web-Crypto AES-GCM-256 + PBKDF2 210k + SHA-256, excludes temporary chats) + UI export & verify drill in Intelligence Lab |
| #25 Live Scoped Capability Leases | `PLANNED` | Upgrade `frontier-2031.ts` primitives into live runtime leases |
| #26 Two-Way External Connectors (Slack/Calendar/Linear) | `BLOCKED` | Requires external OAuth apps & credentials |
| #27 Native Desktop Tray Companion | `BLOCKED` | Requires Tauri/Electron packaging outside web repo |
| #28 Hands-Free Voice Over `/frontier` | `PLANNED` | Couple `voice/*` realtime sessions to Frontier read queries |
| #29 Signed Read-Only Project Portals | `PLANNED` | Extend `shared-chat.tsx` with revocable expiry tokens |
| #30 Repo Hygiene (`99` warnings, dual lockfiles, stale PRs) | `DOCUMENTED` | Zero errors repo-wide; legacy migrations `0017`–`0021`, `build/providers.ts` alias, and open PRs `#2`–`#124` tracked cleanly |

**Phase 3 Verification Evidence:**
- `src/lib/mind/frontier/*.test.ts`: **`17/17` pass** (`1.67s`)
- `src/components/mind/dashboard-live-graph-contract.test.ts`: **`2/2` pass**
- ESLint on all Frontier / OS-rail / regex-hardened files: **`0` errors, `0` warnings** (`command-nexus.tsx`: `0` errors, `2` pre-existing warnings)
- `npm run typecheck`: exit **`0`**
- `npm run build`: exit **`0`** (`frontier-BiNXho0z.js` `89.19 kB` / `26.73 kB` gz; `routes-D1l_Hgtj.js` `1,460.16 kB` / `414.24 kB` gz, **`-7.51 kB`** vs pre-Frontier)
- `npm run check:auth`: sign-in invariant agrees (`on`)
- `scripts/security/endpoint-inventory.test.mjs`: **`4/4` pass**
- Live dev server: `/dashboard` `HTTP 200`, `/frontier` `HTTP 200`, `/` `HTTP 200`

