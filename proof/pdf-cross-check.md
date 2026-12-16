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
| Records who asked, what they want, whether owner approved that exact action, emergency stop state | `src/lib/mind/permission-center.ts`, `PermissionCenterPanel` in `src/components/mind/workspace-control-center.tsx` (mounted in Settings → Safety, owner-isolated via `draftOwner`) | `src/lib/mind/permission-center.test.ts` | Implemented & tested |
| Approve, deny, revoke, or limit a permission | `approvePermission`, `denyPermission`, `revokePermission`, `limitPermission` (`maxUses`, `readOnly`, `scope`, `expiresAt`) | `src/lib/mind/permission-center.test.ts` | Implemented & tested |
| EVE cannot approve a permission or press/clear the stop | `refuseNonOwner` on all mutations (`actor !== "owner"`) | `src/lib/mind/permission-center.test.ts` | Implemented & tested |
| Denied action does not run; approved exact hosted action runs | `authorizeAndRun` | `src/lib/mind/permission-center.test.ts` (denied executor count `=== 0`, approved `=== 1`, mismatch `=== 0`) | Implemented & tested |
| Never says Windows granted permission when Windows has not | `WINDOWS_PERMISSION_NOT_GRANTED`, `windowsPermissionGranted: false` forced even on storage rehydration; added download caveat in `src/components/mind/owner-flow.tsx` | `src/lib/mind/permission-center.test.ts`, `src/lib/mind/owner-flow.test.ts` | Implemented & tested |

### System 2: AI Hub

| Requirement | Code / Guard | Test / Verification | Status |
|---|---|---|---|
| Add provider, enter key, test connection, pick model, disconnect | `src/components/mind/ai-provider-connections.tsx` (explicit **Test connection & refresh models** action) | Verified in source & ESLint | Implemented |
| Missing key reported as unavailable | `evaluateHubProvider` (`src/lib/mind/ai-hub-policy.ts`), `customProviderBlockReason` (`src/lib/mind/provider-catalog.ts`) | `src/lib/mind/ai-hub-policy.test.ts` | Implemented & tested |
| Model not marked able to see, hear, or call tools unless connection test shows that | `verifiedModalities` (`src/lib/mind/ai-hub-policy.ts`) requires `source: "connection_test"` | `src/lib/mind/ai-hub-policy.test.ts` | Implemented & tested |
| New paid providers stay in zero-spend until owner opts in; no credits purchased | `evaluateZeroSpend` + `ProviderRouter` `enforceZeroSpendByDefault` / `paidOptInProviders` (`src/lib/mind/provider-brain.ts`) + UI toggle in `ai-provider-connections.tsx` | `src/lib/mind/ai-hub-policy.test.ts` | Implemented & tested |
| Grok stays connected on existing path | `evaluateHubProvider` preserves `grok`/`xai` path | `src/lib/mind/ai-hub-policy.test.ts` | Implemented & tested |
| Fallback only under owner-approved routing rule; confidential text never sent elsewhere without that rule | `evaluateFallbackRule` + `ProviderRouter` `approvedFallbackRules` / `requireApprovedFallbackRules` / `blockConfidentialFallbackWithoutApproval` + `BrainTask.confidential` + UI toggles | `src/lib/mind/ai-hub-policy.test.ts` | Implemented & tested |
| Live Grok reply proof on production credentials | Requires live `XAI_API_KEY` on deployed host | External gate (`docs/EXTERNAL_BLOCKERS.md`) | Live credential gated |

### System 3: Build Engine

| Requirement | Code / Guard | Test / Verification | Status |
|---|---|---|---|
| Preserved, calls AI Hub & Permission Center gate, stays on hosted workspace | `src/components/mind/build-workspace.tsx`, `src/lib/mind/kimi/hosted-files.server.ts`, `src/lib/mind/kimi/hosted/shell.server.ts` | Existing Build suites + `build-acceptance.test.ts` | Implemented & tested |
| 10-step acceptance sequence (`open_project → read_file → introduce_error → run_build → find_error → fix_file → run_tests → launch_preview → verify_preview → save_project`) | `src/lib/mind/build-acceptance.ts` (uses `ADRIAN_BUILD_WORKSPACE`, `runHostedFileOperation`, `runHostedTerminal`, Permission Center, and real ephemeral HTTP preview) | `src/lib/mind/build-acceptance.test.ts` | Implemented & verified on isolated hosted workspace |
| Live deployed hosted-worker acceptance run | Requires live hosted build worker + owner session | External gate (`docs/EXTERNAL_BLOCKERS.md`) | Live host gated |

### System 4: Local execution service

| Requirement | Code / Guard | Test / Verification | Status |
|---|---|---|---|
| Separate companion (not website pretending to move mouse); owner exact approval; emergency stop refuses; mouse/keyboard/screen/browser stay refused | `desktop/engines/adrian-agents/`, `src/lib/mind/computer-control.ts`, `src/lib/mind/adrian-pc.server.ts`, `src/lib/mind/permission-center.ts` | `src/lib/mind/computer-control.test.ts`, `src/lib/mind/adrian-pc.test.ts`, `src/lib/mind/permission-center.test.ts` | Implemented & tested |
| Closing Adrian window never described as keeping a PC task alive | `src/lib/mind/speak-bot.ts`, `src/lib/mind/adrian-pc.server.ts` (`"No worker stays up after the app closes."`) | `src/lib/mind/adrian-pc.test.ts`, `src/lib/mind/speak-bot.test.ts` | Implemented & tested |
| Live paired Windows PC proof (one approved file/terminal action + one refused mouse request) | Requires physical paired Windows PC & owner execution approval | External hardware gate (`proof/build-order-roadmap.pdf`) | Hardware / pairing gated (NOT claimed done) |

### Explicitly Held After These Four (per PDF)

Windows installer build, startup tray, HyperFrames render, glass redesign, department agent third-party installs, and GitHub tool sweep remain held until owner explicitly says execute and live proofs on the four phases exist.
