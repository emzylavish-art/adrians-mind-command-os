# Manus One-Shot Production Release Card

**Goal:** Promote everything verified into production in **one merge** with minimal Manus credits.

## 1. The One PR to Merge

- **PR `#134`** — branch `arena/53159b74-adrians-mind-command-os` → `main`
- **Contains EVERYTHING verified together in one single unified build (zero features deleted):**
  - Latest `main` (`e72f067`, including `#125`–`#133` Cycle 2 hardening and `#135` stale-session login fix)
  - **Cycles 3–12** (API defense-in-depth `nosniff`/`no-store` closure across every direct route and delegated handler, Omnibar V3, OS theme/contrast/motion persistence, `?` shortcuts dialog, `11/11` Frontier WAI-ARIA tabs with zero duplicate nested `role="tabpanel"`, Blueprint/Lab/Science/DAG/Arena/Causal/Inspector exports, Graph SVG zoom, offline/reconnect banner + Retry error UI, Research Desk custom local URLs, Memory/Persona `/` search, pure Frontier engine hardening)
  - **Cycle 13** (PR `#107` client fix in `eve-workbench.tsx` gating `/api/mind/receipts` on verified `ownerId` with `credentials: "include"` + `cache: "no-store"`, and PR `#108` Research vs. Research website disambiguation)
  - **11 additional open PRs integrated cleanly with union conflict resolution:**
    - `#124` (implementation batch ledger doc)
    - `#123` (research implementation across `team/` + doc)
    - `#122` (long-prompt capture, `MAX_CHAT_MESSAGE_TEXT_CHARS`, `MAX_HISTORY_MESSAGES`, reading position, desktop/worker tests)
    - `#121` (`team/` queue bounds & remote MCP approval)
    - `#119` (persistent chat & background worker `worker:persistent`, combined cleanly with `#122` guards inside `command-app.tsx`)
    - `#115` (voice / TTS routing & stage-routing modules)
    - `#113` (140-profile Style Library, preserving `replaceControlChars`)
    - `#112` (research archive DB migration doc)
    - `#110` (WCAG AA contrast, avatar label-in-name a11y fix, Video call heading level, 44px touch targets, `scripts/visual/accessibility-guardrails.test.mjs`)
    - `#109` (visual transition fixture harness)
    - `#106` (APEX guard/hook/skill scripts, `AGENTS.md`, `team/manifest.json`)
- **Architecture & local verification on this HEAD:**
  - `npm run check:architecture`: **`ok: true, violations: []`** (kept `command-app.tsx` `largestFunctionLines` inside the reviewed `9180` ceiling without raising baseline limits)
  - `npm run typecheck`: exit `0`
  - `npm run check:auth`: dev and build agree — sign-in on
  - `npm run build`: exit `0` (`.vercel/output/nitro.json` + `[pglite]` assets)
  - `node --test 'scripts/**/*.test.mjs'`: **`374/374` pass** (`5` skipped)
  - `accessibility-guardrails.test.mjs` + `fixture-states.test.mjs`: **`16/16` pass**
  - `workspace-nav.test.ts` + `speak-model-routing.test.ts`: **`8/8` pass**
  - Prior targeted suites before `#110`: `105/105` (Cycles 2–13, Frontier, OS, limits, long-text-capture, personalities), `253/253` (persistent-chat + voice), `21/21` (`desktop/` + `workers/`), `155` Python `team/` tests `OK`
  - Re-check `gh pr checks 134` on the latest pushed HEAD before merging (prior `a7762e1` passed `16/16`).

## 2. Exact 3-Step Release Sequence for Manus

1. **Wait for green & merge PR `#134` into `main`:**
   ```bash
   gh pr checks 134
   gh pr merge 134 --merge
   ```
   Wait for Vercel production deployment on `main` to finish cleanly.
2. **Close superseded / already-integrated PRs (do NOT merge these separately — already inside `main` or `#134`):**
   - Prior consolidations: `#136`, `#128`, `#49`, `#107`, `#108`
   - Integrated in this unified build: `#124`, `#123`, `#122`, `#121`, `#119`, `#115`, `#113`, `#112`, `#110`, `#109`, `#106`
3. **Verify live production domain (2-second curl check):**
   ```bash
   for p in / /dashboard /frontier /memory /research /explore /login; do
     printf "%-12s HTTP %s\n" "$p" "$(curl -s -o /dev/null -w '%{http_code}' "https://<PROD_DOMAIN>$p")"
   done
   ```
   Confirm `x-content-type-options: nosniff`, `referrer-policy`, and `x-frame-options: DENY` headers from `vercel.json`, and run production smoke check for sign-in + chat send + `/api/mind/dashboard/status`. (Note: live Supabase DB migrations, paid LLM/TTS providers, and `worker:persistent` daemon runtime require production env/secrets outside CI.)

## 3. Remaining Unmerged PRs (Explicit Deferral — Do NOT Blindly Force Into Cutover)

Only `12` of the `29` open PRs remain unmerged, and each is intentionally held out so production is not broken:

- **Major standalone feature requiring its own rebase PR after `#134` merges:**
  - `#102` (READY, `+14,934/-1,247`, `100` files, `mergeStateStatus: DIRTY`): Hyperbrowser hosted MCP, sign-in and provider routing — conflicts across `22+` core/security/migration files (`routeTree.gen.ts`, `command-app.tsx`, `turn.server.ts`, `login.tsx`, `receipts.ts`, `skills.ts`, `oauth/$connector/disconnect.ts`, `migration-plan.test.mjs`). Rebase `#102` onto `main` after `#134` lands.
- **Drafts with CI failures or conflicting Command Nexus rewrites:**
  - `#105` (DRAFT, `browser-transitions` failing, `+1,852/-409`): Command Nexus dashboard/KPI/financials — conflicts with our evolved `command-nexus.tsx`, `nexus-canvas.tsx`, `nexus.css`, and `command-app.tsx`.
- **Pre-consolidation Nov 2026 drafts & superseded branches (archive/rebase individually only if still wanted):**
  - `#66`–`#62` (DRAFT, Nov 26 C1–C5 audit snapshots), `#50` (DRAFT, Nov 10 EVE Workbench), `#12` (DRAFT, Nov 7 fleet voice, CI failing), `#9` (DRAFT, Nov 3 local agent dispatch, CI failing), `#6` (READY, Nov 3 stacking CSS), `#2` (READY, Nov 1 intent predictor).

## 4. Security / Lockfile Note

- `npm audit --package-lock-only`: **`0` vulnerabilities** (`critical: 0, high: 0, moderate: 0, low: 0`).
- `vercel.json` builds with `npm install --include=dev --no-audit --no-fund`, and zero `.github/` workflows reference `pnpm`.
- GitHub's `52` Dependabot alerts on default branch are a repo-level triage item (likely tied to the unused `pnpm-lock.yaml` — verify before removing or regenerating).
- Existing locked invariants preserved intact: `scripts/frontend-architecture-baseline.json` (unchanged; `check:architecture ok: true`), `nexus-station-collar.json` SHA-256 `432c895d8e1b4cbb43782267039addc43d287ace7953104c05e87d03e860fe7f`, `desktop-update.ts` intentional CORS `*`, and all DB migration filenames (`0001`–`0037`, `0042`, `0043`).
