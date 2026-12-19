# Repository Baseline Validation — 2026-12-16

## Snapshot and scope

- **Source snapshot:** branch `dashboard/evolution-5h`, commit `51d406fe4732225b57935841a2c8f630239f72fe`.
- **Scope:** ran the root build, full typecheck, full lint and repository test runner for the P0 baseline item in [`IMPLEMENTATION_BACKLOG.md`](IMPLEMENTATION_BACKLOG.md).
- **Important distinction:** this report records exact outcomes, not a claim that every gate is green. A check with a failure or runtime limitation is still reported as such.

## Results

| Check | Command and runtime | Result |
|---|---|---|
| Production build | `npm run build` on installed Node 20 | **Exit 0.** Vite/Nitro produced `.vercel/output`; build emitted non-blocking upstream module-level `"use client"` warnings. |
| Full TypeScript check | `npm run typecheck -- --pretty false` on installed Node 20 | **Exit 134.** V8 heap OOM; final GC was around 924 MiB. No TypeScript result was produced. |
| Higher-memory TypeScript diagnostic | `npm exec --yes --package=node@22 -- node --max-old-space-size=1100 node_modules/typescript/bin/tsc --noEmit --pretty false` | **No exit code; stopped after a diagnosed stall.** After 6m46s, the compiler held about 1.19 GiB RSS in Linux `D` (disk-sleep) state, waiting in `folio_wait_bit_common`; `/proc/<pid>/io` showed about 681 MB read. It was stopped rather than left consuming nearly all available memory. This does not count as a pass. |
| Focused dashboard TypeScript check | Temporary project-root config extending `tsconfig.json`, including Command Nexus, Spatial Graph HUD and appearance wiring test; Node 22 `tsc --project .tsconfig-focused.json --pretty false` | **Exit 0.** The two invalid `T.Mesh` type-position references in `nexus-canvas.tsx` had been corrected to the existing `Three` namespace types. Temporary config was removed. This is scoped evidence, not a full-repository typecheck. |
| Lint | `npm run lint` (`eslint .`) on installed Node 20 | **Exit 0; 0 errors, 103 warnings.** Warnings include existing React Hook dependency, Fast Refresh export, and unused-variable notices across the repository. |
| Package test command | `npm run test` on installed Node 20 | **Exit 9.** The runner passes `--experimental-strip-types`, which this installed Node 20 binary rejects as `bad option`. |
| Full repository tests on compatible runtime | `npm exec --yes --package=node@22 -- node scripts/run-tests.mjs` | **Exit 1:** 3,881 tests across 564 suites; 3,874 passed, 1 failed, 6 skipped. Duration about 369 seconds. |
| Failure isolation | Re-ran the same 685 `scripts/` + `src/` test files serially under Node 22 with the `spec` reporter, then ran `src/lib/mind/dashboard/require-dashboard-user.test.ts` by itself | **At this baseline snapshot:** the same single failure reproduced. The assertion expected `/component: AgentCommandCenter/`; `src/routes/dashboard.tsx` wrapped `<AgentCommandCenter />` in a route component and `<main>`. The test's source-text assertion was stale; this did not demonstrate a dashboard runtime failure. The focused test exited 1 at this snapshot. A separate test-only follow-up repaired the assertion and passed the focused and full suites; see [Follow-up after the baseline snapshot](#follow-up-after-the-baseline-snapshot). |
| Appearance regression tests | Node 22 `--experimental-strip-types --test` on `nexus-theme-wiring.test.ts` and `spatial-graph-wiring.test.ts` | **18/18 passed.** |

## Interpretation

- **At baseline source snapshot `51d406fe4732225b57935841a2c8f630239f72fe`,** the production build and full ESLint command passed with warnings, while the full typecheck did not complete inside this environment as configured.
- At that baseline snapshot, Node 20 could not run the package test script, and the Node 22 suite had one deterministic stale public-dashboard source assertion. That historical outcome is preserved above; it is not the current suite status.
- **Follow-up completed:** the separate test-only repair preserved the public/no-auth-gate checks and asserted the existing `<main>` wrapper plus rendered `AgentCommandCenter`. The focused test and full Node 22 suite now pass; exact results and record links are below.
- The follow-up did not resolve the full-repository typecheck limitation. No provider, production account, database migration state, live deployment, credential, or physical-device state was changed or inferred by either batch.

## Follow-up after the baseline snapshot

A separate, test-only batch corrected `src/lib/mind/dashboard/require-dashboard-user.test.ts` to match the current component-arrow route wrapper and assert that its `<main>` contains `<AgentCommandCenter />`. The existing route/command-center no-auth-gate and legacy-shell assertions were preserved; runtime code was not changed.

- Focused Node 22 route test: exit 0, 1/1 passed.
- Targeted ESLint: exit 0.
- Full Node 22 suite at the corrected source state: exit 0; 3,875 passed, 0 failed, 6 skipped across 3,881 tests and 564 suites (355,387 ms).
- The test-only change was pushed in commit `6e0e94c610ea7ef513f5a72191c3f31a6800b354`; its task record and push verification were subsequently committed. See [dashboard public-route test record](../.apex/records/2026-12-16-dashboard-public-route-test.json).

## Refresh procedure

For a future baseline, rerun `npm run build`, `npm run typecheck -- --pretty false`, `npm run lint`, and the repository test runner at a recorded commit. Use Node 22 for tests when the installed Node 20 cannot support the runner's TypeScript stripping flag. The stale dashboard assertion is already repaired; rerun the focused test and full Node 22 suite if that source test changes again. The full-repository typecheck remains unverified until it completes successfully; report any memory or I/O limitation rather than calling it a pass.
