# Adrian's Mind OS — Implementation Batch Ledger (2026-12-15)

This ledger is a durable checkpoint for the active implementation session. It is intentionally committed in a separate branch so stopping or losing a chat session does not erase the work record.

## Operating rules

- Work in bounded batches; every completed batch must be committed and pushed before starting the next.
- Never report a feature as complete from a PR description alone. Verify the exact head SHA and the relevant CI runs.
- Do not merge or deploy as part of this workflow. Production promotion remains an explicit owner decision.
- Do not change production credentials, provider accounts, databases, spending policy, or live trading state.
- Distinguish source implementation, automated verification, browser verification, live-production verification, and infrastructure configuration.

## Active batch queue

| Priority | PR | Workstream | Required completion evidence |
|---|---:|---|---|
| P0 | #122 | Long-prompt capture/export, Supabase key compatibility, workflow pinning, MCP budget wording | Exact-head build, typecheck, script/unit tests, migration rehearsal, dependency checks, interface inventory, browser fixtures; verify TXT preservation, oversize rejection, attachment non-overwrite, print-to-PDF, plain-text and fenced-code copy paths. |
| P0 | #123 | MCP and durable queue resource ceilings; worker child-process I/O lifecycle | Exact-head Python/unit and worker tests; prove non-reading child cannot block heartbeat/deadline; prove bounded stdout/stderr, cancellation, lease-loss and cleanup behavior. |
| P0 | #107 | Receipts API auth/error handling | Recheck exact head, auth regression tests, owner-scope behavior and current production error evidence after authorized deployment. |
| P1 | #121 | Queue reliability and remote MCP approval security | Reconcile stacked commits with #123; verify allowlists, descriptor approval, OAuth audience/PKCE and queue lifecycle without enabling endpoints. |
| P1 | #110 | Accessibility and production surfaces | Complete route inventory, responsive/light-dark states, keyboard and screen-reader checks, and distinguish local fixture evidence from live production evidence. |
| P1 | #105 | Command Nexus dashboard and financial controls | Resolve overlap with #102 before integration; verify owner scope, evidence-backed KPI history, cap/approval semantics and no accidental provider execution. |
| P1 | #113 | 140-profile Style Library | Exact-head tests, browser behavior, custom style persistence, search/favorites/recent use, and proof that styles do not grant permissions. |
| P1 | #115 | Voice model catalogue and opt-in fallback | Exact-head tests; fallback disabled by default; no provider activation/model download without explicit authorization. |
| P2 | #106 | APEX engineering identity and anti-loop contracts | Verify portable skill discovery, role boundaries, bounded execution, checkpoint commits, and truthful stop/resume state. |
| P2 | #102 | Hyperbrowser hosted MCP/provider routing | Verify authentication, session lifecycle, tenant boundaries, explicit endpoint allowlists, and failure handling; no live activation without credentials/approval. |

## Cross-PR integration hazards

- #105 and #102 have documented dashboard overlap and must not be stacked or merged blindly.
- #123 is a follow-on to #121; verify the current base/head relationship and retest the combined result before integration.
- Candidate browser fixture workflows are not proof of live production behavior.
- A green run on a prior commit does not verify a later head. Always record the exact tested SHA.

## Stop/resume checkpoint format

For each batch, append:
1. PR and branch.
2. Exact pushed commit SHA.
3. Files changed and behavioral outcome.
4. Exact-head CI run links and job outcomes.
5. Browser/live verification status.
6. Remaining blockers with owner/action required.

## Current known release boundaries

No merge, production deployment, live provider call, production database mutation, credential change, financial action, or trading action is authorized by this ledger. These boundaries remain in force until explicitly changed by the project owner.

## Session progress checkpoints — 2026-12-15

### Batch: chat staged-text removal
- PR: #122 — https://github.com/emzylavish-art/adrians-mind-command-os/pull/122
- Branch: `fix/supabase-secret-key-compat-2026-12-15`
- Pushed commit: `de6dd8fd82704d43924dd1857f6b3a12859570a6`
- Files: `src/components/mind/chat-pane.tsx`, `src/components/mind/command-app.tsx`.
- Behavior: the chat composer now exposes Remove for a staged long-text attachment and clears the staged file, notice and error state. Existing TXT/PDF/Copy/Code actions remain intact.
- Verification: exact-head production verification workflow #2087 was triggered. At checkpoint time its build, typecheck, script/unit tests and migration jobs were still running; do not claim this batch tested until the run completes successfully.
- Production: no merge or deployment.

### Batch: worker resource ceilings and I/O lifecycle
- PR: #123 — https://github.com/emzylavish-art/adrians-mind-command-os/pull/123
- Branch: `security/mcp-resource-bounds-2026-12-15`
- Exact head: `c51e762bd70a9010b31de2c03d82e651b6977ec5`.
- Verification: exact-head Agent team/REA pull-request run #1067 and push run #1066 succeeded; both execute the `team/**` Python unit suite. Exact-head candidate browser run #1763 succeeded for Chromium fixtures, 200% zoom, Chromium transitions and WebKit layout. PR body was corrected because its previous verification note incorrectly referred to the parent commit.
- Boundaries: repository CI does not prove DNS-rebinding resistance, tenant isolation, OS/container containment or live provider behavior. No merge or deployment.

### Verified existing batch: receipts API authentication repair
- PR: #107 — https://github.com/emzylavish-art/adrians-mind-command-os/pull/107
- Exact head: `92313034ea01e8c08cc4866750d929dfb906eb15`.
- Production verification run #1865: all 11 jobs succeeded, including build, typecheck, all four unit-test shards, script tests, migration rehearsal, dependency diagnostic and interface inventory.
- Candidate browser run #1531: Chromium, Chromium transitions, WebKit layout and 200% zoom all succeeded.
- Scope: authenticated owner-scoped receipts, structured unauthenticated 401 handling, same-origin and payload validation. The reported production runtime error cluster remains unresolved in live production until an authorized merge/deployment; this session did not deploy.

### Batch: visual guardrail regression repair
- PR: #110 — https://github.com/emzylavish-art/adrians-mind-command-os/pull/110
- Branch: `test/visual-accessibility-axe-ci-2026-12-14`
- Commit: `cc7169573b1d6b8734f5d9e82d983aec42642ded`.
- File: `scripts/visual/accessibility-guardrails.test.mjs`.
- Repair: replace a stale source-text assertion that expected inline `new URL(route.request().url()).origin` with assertions for the actual implementation: parse `request.url()` once and compare `url.origin` with the audit origin. The actual route interceptor continues to abort cross-origin requests.
- Exact-head CI: pending at checkpoint.
- Separate production audit blocker: the strict read-only audit intentionally blocks `/api/auth/get-session` and `/api/mind/session`; no authenticated read-only test session was supplied. Its artifact reports zero verified states and a workspace-selector timeout. This is recorded as unverified/blocked, not passed. Do not weaken read-only protections or use live credentials without authorization.

### Exact-head verification update: long-text capture/export + chat remove action
- Commit `de6dd8fd82704d43924dd1857f6b3a12859570a6`.
- Production verification workflow #2087: all 11 jobs passed (build, typecheck, script tests, four unit-test shards, migration rehearsal, dependency diagnostic, interface inventory and lint report job).
- Agent team/REA workflow #1081 and Tool Registry Validation #675 passed.
- Candidate isolated browser workflow #1791: browser zoom and desktop relay passed; Chromium browser fixtures, transitions and WebKit layout remained in progress at this checkpoint.
- Therefore source/build/unit/script verification is green at the exact head; full browser verification is still pending. No merge/deployment.

### Verified batch: APEX V3 autonomous execution and anti-loop contracts
- PR: #106 — https://github.com/emzylavish-art/adrians-mind-command-os/pull/106
- Exact head: `9d6677493f915a7b3f15616afbfe681e98e63405`.
- Exact-head checks all passed: APEX engineering gate #70, Tool Registry Validation #621, Agent team/REA #891, production verification #1710 and candidate browser fixtures #1376.
- Includes portable APEX skill discovery, mandatory root/host instructions, V3 autonomous execution/anti-loop protocol injection into engineering agent prompts, and regression/CI validation.
- Boundary: this makes repository-aware agents discover and receive the skill; it cannot force unrelated hosted chatbots or direct runtimes to load it globally. No merge/deployment.

### Verified batch: 140-profile Style Library
- PR: #113 — https://github.com/emzylavish-art/adrians-mind-command-os/pull/113
- Exact head: `c67ee59bdfa6fd0368fbcda0259ceee90a029e58`.
- Exact-head production verification #2023: all 11 jobs passed (build, typecheck, script/unit tests, migration rehearsal, dependency diagnostic and interface inventory).
- Exact-head candidate browser fixtures #1715: Chromium, transitions, WebKit and 200% zoom all passed.
- Scope remains presentation/style selection and owner-scoped preferences; style profiles do not grant permissions. No merge/deployment.

### Verified batch: voice model catalogue and opt-in speech fallback
- PR: #115 — https://github.com/emzylavish-art/adrians-mind-command-os/pull/115
- Exact head: `ab7ede76441e18c4b9fb6e6c238f221543f441f0`.
- Exact-head production verification #1963: all 11 jobs passed. Candidate browser fixtures #1655: Chromium, transitions, WebKit and 200% zoom all passed. Tool Registry Validation #661 passed.
- Models remain read-only catalogue entries; no downloads, provider activation or default changes. Browser fallback remains owner-opt-in. No merge/deployment.

### Verified with browser limitation: Command Nexus dashboard and financial controls
- PR: #105 — https://github.com/emzylavish-art/adrians-mind-command-os/pull/105
- Exact head: `731100dff6cefb370b9102a4208d41aab2b829ee`.
- Exact-head production verification #2055: all 11 jobs passed.
- Candidate browser run #1755 was cancelled for transitions; other jobs completed (Chromium, WebKit and zoom passed). Full browser verification is incomplete. Keep separate from PR #102 because dashboard overlap and conflict risk are documented; do not merge/stack blindly.

### Visual guardrail follow-up correction
- PR #110 now advances to `d730427c8201e140de235e14cfa446fa748936dc`.
- The first repair commit used over-escaped regular-expression literals and the exact-head script test correctly caught that. The follow-up corrects the regex escaping. This is a second repair, not yet verified; exact-head CI has not appeared in the Actions API at this checkpoint.
- Production read-only audit remains blocked without an authorized authenticated test session; do not relax its API/auth/WebSocket blocking rules.

### Verified batch: consolidated durable queue and remote MCP approval security
- PR: #121 — https://github.com/emzylavish-art/adrians-mind-command-os/pull/121
- Exact head: `cf3cb42c0da7a36b3df906b9cd680ef9bce65034`.
- Exact-head Agent team/REA #1047, production verification #2045 and candidate browser fixtures #1737 all completed successfully.
- PR #123 is explicitly stacked on this branch and adds resource ceilings/worker I/O follow-up. Verify combined ancestry and exact-head tests before any integration. No merge/deployment.

### Verified batch: Hyperbrowser, provider routing and Command Nexus continuation
- PR: #102 — https://github.com/emzylavish-art/adrians-mind-command-os/pull/102
- Exact head: `8ce0c48f1dc132af79f2546c365290ec0f7647cb`; compare reports 841 commits ahead of `main`, 0 behind, 249 changed files.
- Exact-head production verification #1909, candidate browser fixtures #1596, Agent team/REA #957, Tool Registry Validation #651 and voice-clone-server contract #527 all passed. Production verification included repo-gates, all four unit shards, script tests, typecheck, build, migration rehearsal, lint report, interface inventory and dependency diagnostic. Chromium owner/browser fixtures, transitions, WebKit and zoom passed.
- Remaining genuine dependencies: Persistence Mode lacks authoritative spend ledger/cap and enforcement APIs; external credentials, OpenClaw install, migrations 0038–0041 application, production auth/notification secrets, verified Vercel cron, physical-device tests, voice host/weights and IPv6 egress remain unverified. Synthetic browser fixtures are not production-provider evidence.
- This 249-file, 841-commit branch is a large integration unit and must not be merged blindly. No merge/deployment.

### Dashboard browser retry
- PR #105 exact head remains `731100dff6cefb370b9102a4208d41aab2b829ee`.
- Re-ran the previously cancelled Chromium transitions job `152451467130` from workflow #1755; rerun result is pending. Other candidate browser jobs had passed; production verification #2055 passed.

### PR #110 exact-head rerun progress
- Commit `d730427c8201e140de235e14cfa446fa748936dc`: script-test job now passed after regex escaping correction. Build, typecheck, migration rehearsal, interface inventory and dependency diagnostic passed; unit shards/lint report were still running.
- Production read-only job #1799 failed again because it intentionally blocks auth/session endpoints and has no authenticated test session; this remains a release-evidence blocker, not a green production audit.
- Candidate Chromium/accessibility/transitions/WebKit/zoom jobs were still running.

### PR #110 exact-head production verification completed
- For `d730427c8201e140de235e14cfa446fa748936dc`, production verification #2089 completed with all 11 jobs successful: build, typecheck, script tests, four unit shards, migration rehearsal, dependency diagnostic, interface inventory and lint report.
- Candidate browser run #1799: zoom passed; Chromium fixtures, accessibility, transitions and WebKit were still running. Strict production-readonly audit failed because the workspace requires session/auth endpoints that the audit intentionally blocks and no test identity is supplied. This remains the only known blocker in that workflow; no production pass is claimed.

## Final checkpoint refresh — 2026-12-15

### PR #122 long-text capture/export — exact-head fully verified
- Head `de6dd8fd82704d43924dd1857f6b3a12859570a6`.
- Production verification #2087: all 11 jobs passed.
- Agent team/REA #1081 and Tool Registry Validation #675 passed.
- Candidate browser #1791: Chromium fixtures, browser transitions, WebKit layout, 200% zoom and desktop relay all passed.
- This covers the new chat-composer Remove action as well as the existing TXT/PDF/Copy/Code capture/export paths at the repository build/test level. It is not a live production or physical-device verification.

### PR #110 accessibility/production-surface audit — code gates green, live workspace blocked
- Head `d730427c8201e140de235e14cfa446fa748936dc`.
- Production verification #2089: all 11 jobs passed, including the corrected visual guardrail script test.
- Candidate browser #1799: 200% zoom passed; Chromium/accessibility/transitions/WebKit were still running at this checkpoint.
- Strict production-readonly audit failed because the auth/session endpoints are intentionally blocked and no authenticated test identity/session was supplied. Its report had zero verified states. Keep this as an explicit live-production evidence blocker; do not bypass the read-only controls.

### Still running at checkpoint
- PR #105: rerun of previously cancelled browser-transitions job `152503142671`.
- PR #124: documentation-only ledger branch candidate browser workflow #1805 (not a production verification gate).

### Batch: Command Nexus spotlight width regression
- PR #105 — https://github.com/emzylavish-art/adrians-mind-command-os/pull/105
- Commit `06475268c149067d58081ef4d2abd0b42e93e46b`.
- File `src/components/mind/command-search.css`.
- Root cause: the palette had been widened to the full header, while the existing owner-fixture acceptance check requires a centered 560px spotlight. This first failure left the palette open and caused later dashboard checks to cascade-fail.
- Repair: preserve the full-width search input row but center the open palette at a 560px maximum with 16px minimum viewport gutters.
- Exact-head production verification #2090 and candidate browser fixtures #1807 are running; no pass claimed yet.

### Batch: long-text export end-to-end browser acceptance
- PR #122 — https://github.com/emzylavish-art/adrians-mind-command-os/pull/122
- Commit `234780c2a07c55f1122732f7493a0006e39e6da5` adds a synthetic browser transition test for home-composer long-paste capture, exact TXT bytes, exact plain clipboard copy, safe fenced-code copy, PDF print-view completeness/HTML escaping, and removal without duplicating the source into the draft.
- Workflow runs triggered: production verification #2091, Tool Registry Validation #676, Agent team/REA #1082. Browser verification is pending at this checkpoint; do not claim the new test passes until the exact-head candidate browser workflow completes.

### Long-text browser coverage follow-up: chat composer parity
- PR #122 commit `2af83fbac036eb22095bd7fc61486d9b8cb571b3` adds a second isolated browser check for ChatPane: long Unicode paste is intercepted, staged without draft duplication, removable without dispatching a request.
- The preceding commit `234780c2a07c55f1122732f7493a0006e39e6da5` covers home composer TXT/Copy/Code/PDF and remove actions.
- The latest head now includes both composer paths. Exact-head CI is pending; previous green CI applies to the previous head only.

### PR #105 exact-head code verification update
- Commit `06475268c149067d58081ef4d2abd0b42e93e46b` production verification #2090 completed with all 11 jobs successful: build, typecheck, script tests, four unit shards, migration rehearsal, dependency diagnostic, interface inventory and lint report.
- Candidate browser #1807: 200% zoom passed; Chromium fixtures, transitions and WebKit layout were still running at this checkpoint.

### PR #110 release-safety status
- Kept PR #110 in draft state while its strict production-readonly audit has no authenticated test session and verified zero live workspace states. The production code gate #2089 passed all 11 jobs; candidate browser #1799 still has accessibility pending. No merge or deployment.

### PR #122 latest-head code verification
- Head `2af83fbac036eb22095bd7fc61486d9b8cb571b3` production verification #2092: all 11 jobs passed (build, typecheck, script tests, all four unit shards, migration rehearsal, dependency diagnostic, interface inventory, lint report).
- Tool Registry Validation #677 and Agent team/REA #1083 passed.
- Candidate browser #1811 is running the new home/chat composer long-text capture/export browser tests. Exact-head browser completion remains pending.

### PR #105 latest candidate browser progress
- Exact head `06475268c149067d58081ef4d2abd0b42e93e46b`: candidate workflow #1807 Chromium browser fixtures, WebKit layout and 200% zoom passed; Chromium transition suite remains in progress. Do not mark the PR ready until it completes.

### PR #105 dashboard fixture follow-up
- Commit `c483ef2effe43bfba74966ebc23a9459390459c4` corrects an ambiguous Playwright selector: `Panels` targeted the support-panels toggle, while the actual dashboard layout-mode button is labelled `Panels mode`. The test had been collapsing the support panel before checking its Persistence Mode controls, creating cascading false failures.
- Exact-head verification is pending. The previous run's 200% zoom, Chromium browser and WebKit checks passed; the transition/owner-fixture suite is being rerun against the corrected selector.

### PR #122 browser harness correction
- Commit `57d69fceb07a0220fbc616b436058025c1103bb8` fixes the long-text home-composer browser test setup: prior queue tests leave the synthetic page in Build view, so the test now navigates explicitly to the Home/command route and waits for the composer to become visible before pasting.
- The prior candidate run #1811 showed exactly one failure (`home-long-text-capture-export-and-remove`) at the hidden composer locator; all other transition checks passed. Exact-head CI for the corrected test is pending.

### PR #105 support-panel fixture hardening follow-up
- Commit `ec14b3ff268792dd30d3afc67654c4b114fac3aa` replaces the ambiguous dashboard `Panels` click with an explicit `.nexus-support-toggle` state check. It opens support panels only when `aria-expanded` is not `true`, preserving spatial/list mode and ensuring Persistence Mode controls are visible before assertions.
- Exact-head verification is pending.

### PR #123 security hardening: recursive JSON depth
- Latest code head `37d4b1aea6d37661e4915f3d7af96429259edada` normalizes Python `RecursionError` across bounded queue payload/result/event serialization, worker request serialization, and remote MCP request/argument/descriptor/response parsing.
- Regression tests verify deeply nested payloads/arguments fail closed and do not persist queue jobs, spawn worker subprocesses or start remote discovery/network dispatch.
- Exact-head CI is pending; prior green checks apply to the previous PR #123 head only.

### PR #123 recursion regression suite extended
- Latest code head `f045b1a1084c1528abe9910deb9389d4a0213eb1` adds tests for deeply nested queue result serialization (rejection preserves the live claim) and deeply nested remote MCP response JSON parsing, in addition to payload/input/argument/descriptor cases.
- Exact-head verification is pending.

### PR #123 malformed remote response hardening
- Latest code head `98f4c40d3657d7c2291cbd2c7e616e159814763a` also normalizes invalid UTF-8 response decoding as `RemoteMCPError` rather than leaking `UnicodeDecodeError` from untrusted remote MCP bytes; a regression test covers the malformed response.
- Exact-head Agent/REA verification is pending.

### PR #123 explicit JSON depth limit and corrected regression suite
- Latest code head `4a479c46eeb6d93d1c1c020f67cb699e8ba15088` adds `team/json_bounds.py`, an iterative 64-level nesting validator shared by queue, worker and remote MCP request/response paths. It prevents pathological nested containers before JSON serialization or after bounded response parsing, independent of Python's recursion limit.
- Initial exact-head Agent/REA run #1093 failed and exposed invalid assumptions in the first regression tests: 1,500 levels were accepted by this runtime, a mocked network opener was incomplete, and the worker child was accidentally launched by the inadequate depth test. Those tests were corrected; heartbeat test timing was widened.
- Exact-head CI must pass before this batch is considered verified.

### PR #122 home-route browser fixture correction
- Commit `f7f7f349902874ce53e6f40ff26f8dc8a61ded6d` corrects the route assertion in the long-text home-composer test: `/?section=command` renders `data-view="command"`, not `data-view="chat"`. The previous rerun timed out in the helper before reaching the feature test.
- The chat-composer long-text capture/removal test passed in that same browser run. Home-composer export coverage is rerunning against the corrected view selector.

### PR #123 exact-head Python verification completed
- Latest head `4a479c46eeb6d93d1c1c020f67cb699e8ba15088` passed Agent team/REA workflow #1112 after adding `team/json_bounds.py` and the explicit 64-level iterative JSON depth limit.
- The prior #1093 run exposed the need for an explicit depth limit and corrected mock setup; it was a real failed test run and is not counted as passing. The new exact-head suite passes.
- Candidate browser workflow #1836 is still separate/running; no merge/deployment.

### PR #105 latest exact-head code verification
- Head `ec14b3ff268792dd30d3afc67654c4b114fac3aa` production verification #2095 passed all 11 jobs: build, typecheck, script tests, four unit shards, migration rehearsal, dependency diagnostic, interface inventory and lint report.
- Candidate browser #1821: Chromium fixtures, WebKit layout and 200% zoom passed; the owner transition suite remains in progress. PR remains draft pending this final browser result.

### PR #123 runner response depth validation
- Latest code head `4ba1f72274ef51c034d3d6d245d0f80005e03b90` also applies the iterative JSON depth limit to runner stdout after parsing, preventing deeply nested tool results from reaching the worker supervisor.
- Added a subprocess regression that emits a deeply nested response and verifies it is rejected. Exact-head Agent/REA verification is pending.

### PR #123 runner response fixture correction
- Commit `f0bde8768e128fac51bba66437a31962a2b7c51c` fixes a newline-escaping defect in the new nested-runner-response test fixture. The previous generated script contained literal backslash-n text and failed with SyntaxError before reaching the response-depth assertion. The corrected fixture writes a valid deeply nested JSON response.
- Exact-head Agent/REA verification is pending.

### PR #122 latest exact-head code gates
- Head `f7f7f349902874ce53e6f40ff26f8dc8a61ded6d` production verification #2096 passed all 11 jobs; Agent team/REA #1113 and Tool Registry Validation #679 passed.
- Candidate browser #1838 is running the corrected Home command-route fixture and the long-text export/remove browser coverage. Exact-head browser completion remains pending.

### PR #123 exact-head Agent/REA verification completed
- Latest head `f0bde8768e128fac51bba66437a31962a2b7c51c` passed Agent team/REA workflow #1119, including the corrected nested runner-output fixture and iterative JSON depth validation.
- Candidate browser workflow #1845 remains in progress; Python worker/queue/MCP changes are verified by the exact-head Agent/REA suite. No merge/deployment.

### PR #110 candidate accessibility job status correction
- Candidate workflow #1799's Chromium fixtures, transitions, WebKit and zoom completed successfully; the accessibility job was **cancelled**, not passed. The strict production-readonly job still failed for lack of an authenticated read-only test session. PR #110 remains draft; authenticated live states and accessibility audit are unverified.

### PR #110 accessibility retry initiated
- Re-ran cancelled candidate accessibility job `152502478361` from workflow #1799. Result pending; it remains unverified until the rerun completes. PR #110 stays draft because the authenticated production-readonly audit is still blocked.

### PR #122 PDF popup fixture isolation
- Commit `5ad33feef03f360d5b14aef604f954c558279a4b` restores the native `window.open` in a `finally` block after the browser-handoff fixture. The prior run's home long-text test failed at the PDF popup because the earlier fixture left `window.open` mocked; chat-composer capture/removal passed.
- Exact-head production and browser verification is pending.

### PR #105 cancelled browser transition retry
- Candidate workflow #1821's browser-transition job was cancelled; Chromium fixtures, WebKit and 200% zoom had passed. Re-ran the cancelled job `152524908505` against exact head `ec14b3ff268792dd30d3afc67654c4b114fac3aa`; outcome pending. PR remains draft until transition verification completes.
