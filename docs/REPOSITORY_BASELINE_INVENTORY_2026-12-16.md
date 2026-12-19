# Repository Baseline Inventory — 2026-12-16

## Purpose and evidence boundary

This inventory completes the first P0 item in [`IMPLEMENTATION_BACKLOG.md`](IMPLEMENTATION_BACKLOG.md). It is a source-tree inventory, not an audit of deployed behavior or live integrations.

- **Repository snapshot:** branch `dashboard/evolution-5h`, commit `77cc454c22a1ef060e7334f4cf8328f8a856f1ad`.
- **Counting boundary:** files returned by `git ls-files -z` at that commit (3,263 tracked paths). Generated output, `node_modules`, ignored local data and untracked files are not counted.
- **Method:** a one-shot Python 3 inventory read the tracked-path list, parsed the root and desktop `package.json` files and `package-lock.json`, then grouped paths by the rules in each table below. Route-tree generated output is excluded from route-source counts.
- **Not established here:** whether any migration is applied, whether a provider/account/worker is connected, whether production is deployed or healthy, or whether a browser/device integration is live. A source file, environment variable, workflow or test mock is not runtime evidence.

## Inventory

| Area | Repository evidence at the snapshot | Counting rule / notes |
|---|---|---|
| Application routes | **102 route-source modules:** 14 non-API modules and 88 API modules. The 14 include the `__root.tsx` layout and 13 leaf UI route modules. | `src/routes/**/*.{ts,tsx,js,jsx}`; API is `src/routes/api/**`. The generated `src/routeTree.gen.ts` is not counted. API module groups: 1 `auth`; 20 directly under `mind`; 11 `build`; 2 `dashboard`; 2 `fleet`; 11 `kimi`; 4 `mcp`; 6 `media`; 1 `notifications`; 2 `nuance`; 8 `oauth`; 7 `pairing`; 8 `pc`; 1 `schedules`; 4 `voice`. These are source modules, not a count of distinct HTTP methods or deployed endpoints. |
| Package manifests and commands | **2 tracked manifests.** Root `package.json`: 80 dependencies, 24 devDependencies, 32 npm scripts. `desktop/package.json`: 0 dependencies, 2 devDependencies, 0 scripts. Root `package-lock.json`: lockfile v3 with 1,249 `packages` entries. | Direct declarations come from each manifest; the lock entry count includes the lockfile's root entry and transitive entries. The root package is named `app-builder-workspace`; desktop is named `adrians-mind`. |
| Database migrations | **48 tracked SQL files:** 47 directly under `migrations/` and one at `migrations/auth/0001_auth.sql`. | Counted tracked `.sql` files under `migrations/` or `supabase/migrations/`. The observed numbered top-level names range from `0001` to `0043`, with filename gaps at `0012`, `0014`, and `0038`–`0041`, and multiple suffix-qualified migrations sharing a numeric prefix. Those filename observations do **not** prove a migration is absent from, unapplied to, or out of sync with any database. |
| Agent/runtime code | `team/` has **52 tracked files** (29 Python, 20 Markdown, 3 JSON), including **15** `team/agents/*.md` role specifications. `agent/windows/` has **10** tracked installer/desktop-agent files. `src/lib/mind/` has **21** agent/orchestration-named files, including implementation and tests. | Counts are path-based: `team/**`, `agent/windows/**`, and `src/lib/mind/**` paths whose names contain `agent` or `orchestrat`. These areas overlap with route/UI surfaces and are not a claim that every declared agent is running. |
| Scripts | **176 tracked paths** under `scripts/` (99 directly under that directory; 77 nested). Extensions: 159 `.mjs`, 4 `.sh`, 1 `.mts`, 1 `.ts`, 1 `.py`, 1 `.ps1`, 6 `.json`, 1 `.html`, 1 `.md`, and 1 extensionless path. | Counts include test files, helper data/config and documentation stored below `scripts/`; they are not 176 independently runnable commands. |
| Tests | **709 tracked files** matching the filename conventions `*.test.*`, `*.spec.*`, `test_*.py`, or `*_test.py` / `*_test.go` / `*_test.rs`. | Top-level location counts: `src` 631, `scripts` 54, `team` 12, `desktop` 5, `tools` 5, `policies` 1, `workers` 1. This is a file inventory, not a test execution result; some files are source-level contracts or fixtures. |
| Deployment/build configuration | **15 selected tracked files:** `.devcontainer/devcontainer.json`, `.dockerignore`, eight `.github/workflows/*.yml`, `Dockerfile.mcp`, `vercel.json`, `vite.config.ts`, and two `workers/*/wrangler.jsonc` files. | The eight workflows are `apex-engineering-gate.yml`, `candidate-browser.yml`, `dashboard-verify.yml`, `nexus-assets.yml`, `paperclip-preflight.yml`, `publish-mcp-image.yml`, `rea-tests.yml`, and `tool-registry.yml`. This lists selected build/deployment entrypoints, not every environment-specific setting. |

## Refresh procedure

1. Record the new `git rev-parse HEAD` before counting.
2. Use `git ls-files -z` as the file universe; do not count generated or ignored content.
3. Reapply the route, migration, test-name and agent-path rules stated above; parse the package manifests and lockfile rather than inferring from dependency folders.
4. Compare changes with the current backlog and update this report only when counts or evidence actually change.
5. Re-run `npm run apex:guard` for engineering changes. Keep live-service claims separate and require real, timestamped verification evidence.

## Follow-up status

This inventory remains a point-in-time count of checked-in repository artifacts from the recorded source snapshot; later commits may change those counts. The inventory checkbox is complete. Subsequent P0 work also completed the build/typecheck/lint/test result capture in [the baseline validation report](BASELINE_VALIDATION_2026-12-16.md) and reconciled current stale P0 claims in [the documentation reconciliation](DOCS_RECONCILIATION_2026-12-16.md). Still-open P0 items are the secret/environment-example and ignore-rule review, Windows installer path testing in a disposable environment, and an evidence-backed integration capability matrix. No production action or external-account access was performed for this inventory.
