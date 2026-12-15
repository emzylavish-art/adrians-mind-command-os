# Evolution Plan

Branch: `arena/53159b74-adrians-mind-command-os` (base commit `f82ced7`, `0` commits behind `origin/main`, `13` ahead of `main`).

## Rules Applied

- **Zero deletions:** Superseded lines are kept inside `@deprecated 2026-12-15` comment blocks.
- **Additive first:** Existing `.data/worker-status.json` fallback behavior stays intact inside `readWorkerStatusFile()`.
- **One commit per connection:** Commit format `evolve: connected <module> to <target> via <mechanism>`, each strictly under 400 lines.
- **Scope:** Only files under `src/`, `scripts/`, `docs/`, and `config/` are touched.

---

## Wave 1 — Safe Standalone Connections (No Dependents, Non-Auth/Payment/KYC/Trading)

`src/lib/mind/worker-heartbeat.server.ts` has `0` production importers and `0` dependents blocking it. It already implements `readWorkerStatusFile()`, which reads `mind_worker_heartbeat` (migration `0037_hosted_worker_heartbeat.sql`) on Neon and falls back identically to `.data/worker-status.json` locally.

| Step | Module | Target | Mechanism | Rollback Commit |
| --- | --- | --- | --- | --- |
| 1.1 | `src/lib/mind/worker-heartbeat.server.ts` | `src/lib/mind/server.ts` (`workerHealth`) | Call `readWorkerStatusFile()` inside `workerHealth` handler; preserve prior `readFileSync` block under `@deprecated 2026-12-15` | `f82ced7` |
| 1.2 | `src/lib/mind/worker-heartbeat.server.ts` | `src/routes/api/mind/dashboard/health.ts` | Call `readWorkerStatusFile()` in `GET` handler; keep `interpretWorkerHealth(` intact for `endpoint-inventory.json` contract; preserve prior `readFileSync` line under `@deprecated 2026-12-15` | Wave 1.1 commit |

**Verification gate after Wave 1:** `worker-health.test.ts`, `worker-loop.test.ts`, `mcp-list-state.test.ts`, `scripts/security/endpoint-inventory.test.mjs`, full 4-shard source suite, `--scripts`, `eslint`, `typecheck`, `check:auth`, `check:architecture`.

---

## Wave 2 — Already-Connected Dependencies & Preserved Inactive Modules

Core persona/router dependencies are **already connected** in prior commits on this branch:

- `config/initiative-execution.json` → `src/lib/mind/persona-router.ts` (`e0b6e1f`)
- `src/lib/mind/skill-catalog.generated.ts` → `src/lib/mind/persona-router.ts` and `skill-instructions.server.ts` (`e0b6e1f`)
- `src/lib/mind/persona-router.ts` → `src/lib/mind/prompt.ts` (`e0b6e1f`)
- `src/lib/mind/persona-router.server.ts` → `src/lib/mind/turn.server.ts` (`f82ced7`)
- `src/lib/mind/voice/call.server.ts` → `reserveDispatchAttempt` / `runSettledDispatch` (`f82ced7`)

Candidates intentionally **not** wired in Wave 2 (preserved untouched to avoid regressions or fake integration):

- `src/lib/mind/three-tier-router.ts`: awaits local Tier-1/Tier-2 daemon runtime (`127.0.0.1:9400`); no live local model server in web runtime.
- `src/lib/mind/persona-select-action.ts`: `persona-directory.tsx` already emits honest retry banners via `emitFailure("persona", mountFailure(...))`; wiring a second banner duplicates the failure UI.
- `src/lib/mind/skill-preferences.ts`: client-side `v2` preference store superseded on the server by revision-locked `skill-instructions.server.ts`.
- `src/lib/mind/skill-refresh.ts`: `command-app.tsx:8959` drives refresh directly via `setSkillRefreshNonce`; adding an import to `command-app.tsx` adds runtime coupling to the 10,255-line monolith without fixing a defect.
- `src/lib/mind/model-route-display.ts`: `registered (test-only)` — covered by `src/lib/mind/model-route-display.test.ts`; intentionally not wired into `command-app.tsx:2054` because its formatted `"Grok · "` / Orchestrator labels differ from current UI copy.
- `src/lib/mind/memory/index.ts` & 12 barrel/declaration files: re-export modules that are already imported directly.
- `scripts/schedule-worker.mjs`: explicitly documents itself as local-only (`hosted: false`, `.data/pglite`); intentionally does not call `writeWorkerHeartbeat()` so it never misreports as a hosted worker.

---

## Wave 3 — Auth, Payments, KYC & Trading Execution (Registered & Inert — Human Review Required)

These modules are registered, documented, and kept **unactivated / unmodified** pending explicit owner approval:

- `src/lib/auth/identity-continuity.ts` — Supabase fallback-login guard (`test-only`; requires auth flow review before wiring into `session-resolution.ts` / `verify.server.ts`).
- `src/lib/mind/dashboard/require-dashboard-user.ts` — registered RPC gate in `scripts/security/endpoint-inventory.json:2014` (`mobile-structure-wired.test.ts:33`); untouched.
- `migrations/0042_router_classifications.sql` — checked in and tracked by `scripts/migration-plan.test.mjs`, numbered after PR `#102` (`0038`–`0041`); requires explicit owner rollout to production Postgres/Supabase.
- `src/lib/mind/financial-policy.server.ts`, `src/lib/mind/voice/call.server.ts`, `src/lib/mind/dispatch-attempt.ts` — already live; no further mutation without owner approval.
- Open GitHub items untouched: `52` Dependabot alerts (alerts API `403`), `26` open PRs (`#2`–`#124`).

---

## Rolled Back

_None._
