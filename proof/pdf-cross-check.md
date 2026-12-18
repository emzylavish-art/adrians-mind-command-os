# PDF Cross-Check Ledger

Verified directly against extracted text from every `.pdf` file in this repository (`proof/build-order-roadmap.pdf`, 2 pages; `proof/trust-boundary-brief.pdf`, 1 page) on 2026-12-16. No other PDF files exist anywhere in the workspace or git history.

The original PDFs and matching `.md` files remain untouched.

## 1. `proof/trust-boundary-brief.pdf` (1 page)

| Requirement | Code / Guard | Test / Verification | Status |
|---|---|---|---|
| Website is NOT Windows software; desktop build stays unbuilt until explicitly approved | `src/components/mind/owner-flow.tsx`, `src/lib/mind/owner-flow.ts` | `src/lib/mind/owner-flow.test.ts` | Implemented |
| Speak opens as a system call; face stays on Intelligence layer, call screen does not show it | `src/components/mind/speak-stage.tsx`, `src/components/mind/eve-workbench.tsx` | Verified in source & prior proof PNGs | Implemented |
| In-tab microphone stops when tab closes; cannot continue after tab closes or follow into other apps | `src/lib/mind/owner-flow.ts` (`recordingContinuesAfterTabClose() === false`), `src/lib/mind/task-recording.ts` (`pagehide`) | `src/lib/mind/owner-flow.test.ts` | Implemented |
| Emergency stop on same screen; only owner can press it; Approve and Run disabled while on; **EVE cannot clear it** | **Fixed contradiction** in `src/components/mind/owner-flow.tsx:120` (previously said "EVE can press Clear"); `src/lib/mind/permission-center.ts`, `src/lib/mind/computer-control.ts`, `src/lib/mind/turn.server.ts:552` (now re-checks `checkStop()` before `runAdrianPc`) | `src/lib/mind/owner-flow.test.ts`, `src/lib/mind/permission-center.test.ts`, `src/lib/mind/computer-control.test.ts` | Implemented & tested |
| Four hosted actions (`file_read`, `file_write`, `file_delete`, `terminal`); Run disabled until exact action approved; approving write does not approve read/delete/terminal | `src/lib/mind/owner-flow.ts`, `src/components/mind/owner-flow.tsx`, `src/lib/mind/kimi/hosted-files.server.ts`, `src/lib/mind/kimi/hosted/shell.server.ts` | `src/lib/mind/owner-flow.test.ts`, `src/lib/mind/permission-center.test.ts` | Implemented & tested |
| Mouse, keyboard, browser pointer, Windows PC files, background mic, and Windows desktop software stay blocked; pairing/Approve/EVE cannot turn them on | `src/lib/mind/owner-flow.ts`, `src/lib/mind/permission-center.ts` (`ALWAYS_BLOCKED_WEB_ACTIONS`), `src/lib/mind/computer-control.ts`, `src/lib/mind/fleet/equal-capabilities.ts` | `src/lib/mind/owner-flow.test.ts`, `src/lib/mind/permission-center.test.ts`, `src/lib/mind/computer-control.test.ts` | Implemented & tested |

## 2. `proof/build-order-roadmap.pdf` (2 pages)

### System 1: Permission Center

| Requirement | Code / Guard | Test / Verification | Status |
|---|---|---|---|
| Records who asked, what they want, whether owner approved that exact action, emergency stop state | `src/lib/mind/permission-center.ts`, `src/lib/mind/permission-center.server.ts`, `src/routes/api/mind/permissions.ts`, `PermissionCenterPanel` in `src/components/mind/workspace-control-center.tsx` (server-backed, owner stop toggle via `command-app.tsx:9335`) | `src/lib/mind/permission-center.test.ts`, `src/lib/mind/permission-center.server.test.ts`, live HTTP `GET/POST /api/mind/permissions` | Implemented, server-wired & live-verified |
| Approve, deny, revoke, or limit a permission | `approvePermission`, `denyPermission`, `revokePermission`, `limitPermission` (`maxUses`, `readOnly`, `scope`, `expiresAt`) persisted per owner in `permission-center.server.ts` | `src/lib/mind/permission-center.test.ts`, `src/lib/mind/permission-center.server.test.ts` | Implemented, server-wired & tested |
| EVE cannot approve a permission or press/clear the stop | `refuseNonOwner` on all mutations (`actor !== "owner"`) in both client helper and `/api/mind/permissions`; workbench copy fixed (`eve-workbench.tsx:345`) | `src/lib/mind/permission-center.test.ts`, `src/lib/mind/permission-center.server.test.ts`, `src/lib/mind/owner-flow.test.ts`, live HTTP `403` on `actor: "eve"` | Implemented, server-wired & live-verified |
| Denied action does not run; approved exact hosted action runs | `authorizeAndRun` + server `mutatePermissionCenter` + audit hooks in `providers.ts`, `kimi/files.server.ts`, `build/terminal.ts`, `pc/{approve,deny}.ts`, `kimi/hosted/acp-client.ts`, `kimi/acp.server.ts` | `src/lib/mind/permission-center.server.test.ts`, `src/lib/mind/build-acceptance.test.ts`, live HTTP acceptance proof (`deniedDeleteChecked: true`, `21` events) | Implemented, cross-wired & live-verified |
| Never says Windows granted permission when Windows has not | `WINDOWS_PERMISSION_NOT_GRANTED`, `windowsPermissionGranted: false` forced in client, server store, and `/api/mind/permissions`; download caveat in `src/components/mind/owner-flow.tsx` | `src/lib/mind/permission-center.test.ts`, `src/lib/mind/permission-center.server.test.ts`, `src/lib/mind/owner-flow.test.ts`, live HTTP proof | Implemented, server-wired & live-verified |

### System 2: AI Hub

| Requirement | Code / Guard | Test / Verification | Status |
|---|---|---|---|
| Add provider, enter key, test connection, pick model, disconnect | `src/components/mind/ai-provider-connections.tsx` (**Test connection & refresh models**, **Disconnect (remove)**, server-backed status grid & guardrails) | ESLint (`0` errors), `endpoint-inventory.test.mjs`, live `GET /api/mind/providers` | Implemented & server-wired |
| Missing key reported as unavailable | `evaluateHubProvider`, `buildHubProviderStatuses` (`src/lib/mind/ai-hub-policy.server.ts`) returned by `GET /api/mind/providers` | `src/lib/mind/ai-hub-policy.test.ts`, `src/lib/mind/ai-hub-policy.server.test.ts`, live `GET /api/mind/providers` (`grok: "unavailable"`) | Implemented, server-wired & live-verified |
| Model not marked able to see, hear, or call tools unless connection test shows that | `verifiedModalities` (`src/lib/mind/ai-hub-policy.ts`) requires `source: "connection_test"` | `src/lib/mind/ai-hub-policy.test.ts`, `src/lib/mind/ai-hub-policy.server.test.ts`, live `GET /api/mind/providers` | Implemented, server-wired & live-verified |
| New paid providers stay in zero-spend until owner opts in; no credits purchased | `ai-hub-policy.server.ts` + `turn.server.ts` (`checkAiHubZeroSpendForProvider` returns `403` on non-`:free` `custom:` providers without opt-in) + `ProviderRouter` + owner-only `POST /api/mind/providers` `action: "guardrails"` + UI opt-in toggle | `src/lib/mind/ai-hub-policy.test.ts`, `src/lib/mind/ai-hub-policy.server.test.ts`, `turn.server` suites, live HTTP `403` on non-owner edit | Implemented, server-wired & live-verified |
| Grok stays connected on existing path | `resolveAiHubBuildTarget` (`ai-hub-policy.server.ts`) feeds `BuildEnvRoute` into `kimi/acp.server.ts` + `kimi/hosted/acp-client.ts` | `src/lib/mind/ai-hub-policy.server.test.ts`, `kimi/*` suites | Implemented & server-wired |
| Fallback only under owner-approved routing rule; confidential text never sent elsewhere without that rule | `checkAiHubFallbackPolicy` enforced in `src/lib/mind/turn.server.ts` (`403`) + `ProviderRouter` (`src/lib/mind/provider-brain.ts`) + UI add/remove approved fallback rules | `src/lib/mind/ai-hub-policy.test.ts`, `src/lib/mind/ai-hub-policy.server.test.ts`, `turn.server` suites | Implemented & server-wired |
| Live Grok reply proof on production credentials | Requires live `XAI_API_KEY` on deployed host | External gate (`docs/EXTERNAL_BLOCKERS.md`) | Live credential gated |

### System 3: Build Engine

| Requirement | Code / Guard | Test / Verification | Status |
|---|---|---|---|
| Preserved, calls AI Hub & Permission Center gate, stays on hosted workspace | `src/components/mind/build-workspace.tsx`, `src/components/mind/build-acceptance-card.tsx`, `src/lib/mind/kimi/acp.server.ts`, `src/lib/mind/kimi/hosted/acp-client.ts`, `src/lib/mind/kimi/files.server.ts`, `src/routes/api/mind/build/terminal.ts` | `kimi/*` suites + `build-acceptance.test.ts` + live HTTP `POST /api/mind/build/acceptance` | Implemented, cross-wired & live-verified |
| 10-step acceptance sequence (`open_project → read_file → introduce_error → run_build → find_error → fix_file → run_tests → launch_preview → verify_preview → save_project`) | `src/lib/mind/build-acceptance.ts` (`createRoadmapAiHubRouter` + `DryRunBrainAdapter`, `missing-provider` check, denied `file_delete` proof, Permission Center gating) + `src/routes/api/mind/build/acceptance.ts` (`403` halted, `409` non-`dev-user`, persists `permissionState`) + `BuildAcceptanceCard` UI | `src/lib/mind/build-acceptance.test.ts`, live HTTP `200` (10/10 steps, `previewStatus: 200`, `deniedDeleteChecked: true`) and `403` when halted | Implemented, UI/API wired & live-verified on isolated hosted workspace |
| Live deployed hosted-worker acceptance run | Requires live hosted build worker + owner session | External gate (`docs/EXTERNAL_BLOCKERS.md`) | Live host gated |

### System 4: Local execution service

| Requirement | Code / Guard | Test / Verification | Status |
|---|---|---|---|
| Separate companion (not website pretending to move mouse); owner exact approval; emergency stop refuses; mouse/keyboard/screen/browser stay refused | `desktop/engines/adrian-agents/{runtime,windows-acceptance}.mjs`, `src/lib/mind/computer-control.ts`, `src/lib/mind/adrian-pc.server.ts`, `src/lib/mind/permission-center.ts`, `src/components/mind/workspace-control-center.tsx` (`Run approved action` disabled until exact approval; `ALWAYS_BLOCKED_WEB_ACTIONS` badge + disabled Approve/Limit/Run) | `src/lib/mind/computer-control.test.ts`, `src/lib/mind/adrian-pc.test.ts`, `src/lib/mind/permission-center.test.ts`, `desktop/engines/adrian-agents/*.test.mjs` (`13/13`, incl. `mouse-refusal`), live HTTP `403` on `pc_mouse` | Implemented & tested |
| Closing Adrian window never described as keeping a PC task alive | `src/lib/mind/speak-bot.ts`, `src/lib/mind/adrian-pc.server.ts` (`"No worker stays up after the app closes."`) | `src/lib/mind/adrian-pc.test.ts`, `src/lib/mind/speak-bot.test.ts` | Implemented & tested |
| Live paired Windows PC proof (one approved file/terminal action + one refused mouse request) | `desktop/engines/adrian-agents/windows-acceptance.mjs` reports `BLOCKED` off Windows (`exit=2`, all 6 checks incl. `mouse-refusal`) | Requires physical paired Windows PC & owner execution approval | Hardware / pairing gated (NOT claimed done) |

### Full Verification Summary (2026-12-16)

- All 4 source test shards: **3,698/3,698 pass, 0 fail, 1 skipped** (`0`: 823/823, `1`: 967/967, `2`: 1,030/1,030, `3`: 878/879).
- Scripts suite: **392/392 pass, 0 fail, 5 skipped**. Desktop companion suite (`desktop/engines/adrian-agents/*.test.mjs`): **13/13 pass**. Python team suite: **157/157 OK**.
- `npm run typecheck`: exit 0. `npm run check:architecture`: `ok: true`. `npm run check:auth`: dev and build agree (`sign-in on`).
- `npm audit --package-lock-only`: **0 vulnerabilities** (`vite@8.3.8` fixes `GHSA-p4f5-76q4-ffq7`).
- `npm run build`: client 6.78s, SSR 6.74s, exit 0.
- Live HTTP proof on `http://127.0.0.1:8080`: denied `file_write` (`ran: false`), approved `file_write` (`ran: true`), approved `file_read` (`"live-hosted-proof"`), mismatched action refused (`ran: false`), approved `file_delete` (`ran: true`), approved `terminal` (`"hosted-ok"`), `pc_mouse` approve refused (`403`), Build 10-step acceptance (`10` steps, `previewStatus: 200`, `deniedDeleteChecked: true`), missing `XAI_API_KEY` + missing provider (`"unavailable"`).

### Explicitly Held After These Four (per PDF)

Windows installer build, startup tray, HyperFrames render, glass redesign, department agent third-party installs, and GitHub tool sweep remain held until owner explicitly says execute and live proofs on the four phases exist.
