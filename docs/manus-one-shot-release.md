# Manus One-Shot Production Release Card

**Goal:** Promote everything verified into production in **one merge** with minimal Manus credits.

## 1. The One PR to Merge

- **PR `#134`** — branch `arena/53159b74-adrians-mind-command-os` → `main`
- **Contains EVERYTHING verified together in one single green build:**
  - Latest `main` (`e72f067`, including `#133` Cycle 2 hardening and `#135` stale-session login fix)
  - **Cycles 3–12** (API defense-in-depth `nosniff`/`no-store` closure across every direct route and delegated handler, Omnibar V3, OS theme/contrast/motion persistence, `?` shortcuts dialog, `11/11` Frontier WAI-ARIA tabs with zero duplicate nested `role="tabpanel"`, Blueprint/Lab/Science/DAG/Arena/Causal/Inspector exports, Graph SVG zoom, offline/reconnect banner + Retry error UI, Research Desk custom local URLs, Memory/Persona `/` search, pure Frontier engine hardening)
  - **Cycle 13** (PR `#107` client fix in `eve-workbench.tsx` gating `/api/mind/receipts` on verified `ownerId` with `credentials: "include"` + `cache: "no-store"`, and PR `#108` Research vs. Research website disambiguation)
- **Prior PR `#134` CI milestone (`217b7a5`):** `16/16` green (`Vercel Deployments – Adrian`, `browser`, `browser-transitions`, `browser-zoom`, `webkit-layout`, `build`, `typecheck`, `lint-report`, `migration-rehearsal`, `script-tests`, `interface-inventory`, `dependency-audit-diagnostic`, `unit-tests 0..3`). Re-check `gh pr checks 134` on the latest HEAD before merging.

## 2. Exact 3-Step Release Sequence for Manus

1. **Wait for green & merge PR `#134` into `main`:**
   ```bash
   gh pr checks 134
   gh pr merge 134 --merge
   ```
   Wait for Vercel production deployment on `main` to finish cleanly.
2. **Close superseded PRs (do NOT merge these separately — already inside `main` or `#134`):**
   - `#136` (Cycle 3 header subset — superseded by `#134`)
   - `#128` (stale-session login fix — already merged as `#135` / `e72f067`)
   - `#49` (Supabase CA in `scripts/migrate.mjs` — already present via `supabasePostgresPoolOptions` + `SUPABASE_ROOT_2021_CA`)
   - `#107` (receipts 401 server + client fix — server already on `main`, client fixed in `#134`)
   - `#108` (`Research` vs `Research website` disambiguation — included in `#134` without touching locked `command-app.tsx`)
3. **Verify live production domain (2-second curl check):**
   ```bash
   for p in / /dashboard /frontier /memory /research /explore /login; do
     printf "%-12s HTTP %s\n" "$p" "$(curl -s -o /dev/null -w '%{http_code}' "https://<PROD_DOMAIN>$p")"
   done
   ```
   Confirm `x-content-type-options: nosniff`, `referrer-policy`, and `x-frame-options: DENY` headers from `vercel.json`, and run production smoke check for sign-in + chat send + `/api/mind/dashboard/status`.

## 3. Do NOT Merge in This Cutover (Safe Deferral List)

All remaining open PRs fall into three buckets — leave them out of this release to avoid regressions or conflicts:

- **Docs-only, `MERGEABLE/CLEAN` (optional anytime, zero runtime risk):** `#124` (batch ledger), `#112` (research archive DB migration doc).
- **Large / conflicting feature branches (`CONFLICTING/DIRTY` — require dedicated rebase & testing):** `#122` (long-prompt capture / workflows), `#121` (queue & remote MCP approval), `#119` (persistent agent worker), `#115` (TTS catalogue), `#113` (140-profile Style Library), `#109` (visual transition test harness), `#106` (APEX engineering mode), `#102` (Hyperbrowser hosted MCP — 100 files, +14,934/-1,247), `#6` (CSS stacking pass), `#2` (intent predictor).
- **Drafts (`DRAFT` — work in progress, keep unmerged):** `#123`, `#110` (1 CI fail), `#105` (1 CI fail), `#66`–`#62` (Nov audit drafts), `#50`, `#12` (1 CI fail), `#9` (1 CI fail).

## 4. Security / Lockfile Note

- `npm audit --package-lock-only`: **`0` vulnerabilities** (`critical: 0, high: 0, moderate: 0, low: 0`).
- `vercel.json` builds with `npm install --include=dev --no-audit --no-fund`, and zero `.github/` workflows reference `pnpm`.
- GitHub's `52` Dependabot alerts on default branch are a repo-level triage item (likely tied to the unused `pnpm-lock.yaml` — verify before removing or regenerating).
- Existing locked invariants preserved intact: `command-app.tsx` (`10,151` lines), `nexus-station-collar.json` SHA-256 `432c895d8e1b4cbb43782267039addc43d287ace7953104c05e87d03e860fe7f`, `desktop-update.ts` intentional CORS `*`, and all DB migration filenames (`0001`–`0037`, `0042`, `0043`).
