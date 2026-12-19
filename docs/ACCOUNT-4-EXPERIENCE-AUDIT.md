# Account 4 experience audit

Baseline: branch `arena/79e33edb-adrians-mind-command-os`, based on `fb4c681`; reviewed after checkpoint `b1c4994`. This is an evolving source-and-test audit, not a claim of end-to-end completion. No owner screenshots were attached to this conversation, so the described screenshots have not been examined. Production and real external accounts have not been tested.

| Area | Evidence and current classification | Dependencies / next verification |
| --- | --- | --- |
| Chat | **Partially functional.** `chat-pane.tsx` renders messages, composer, reply actions, attachments, stream text and a tool timeline. `command-app.tsx` folds actual tool events and scopes the timeline to owner and active conversation. Timeline presentation now distinguishes queued, approval, running and terminal outcomes; unit-tested, real tool invocation not browser-verified in this iteration. | Account 3 owns execution, approvals and provider routing. Exercise a real authorized tool and its approval/error states; test drafts and mobile composer with actual messages. |
| Work and Build | **Partially functional / worker availability not verified.** `build-workspace.tsx` exposes project/task selection, draft recovery, job statuses, browser status, evidence and `code-ide.tsx`. An absent hosted worker is explicitly reported. Source inspection is not proof of a live build. | Account 3 owns hosted/paired execution and browser workers. Test task preservation on failure and project switching; verify with a provisioned worker before calling execution functional. |
| Intelligence | **Partially functional / credentials may be required.** `eve-workbench.tsx` exposes tasks, conversation links and `nuance-call.tsx`. The latter checks provider state and microphone permission before starting a call. An actual Nuance session was not tested. | Account 3 owns provider session implementation; verify unavailable, permission and real-call states with authorized credentials. Inspect model-selection path and capability evidence. |
| Speak | **Partially functional.** A temporary 0.75–3× read-aloud selector controls HTML audio and next browser-speech output; it resets when Speak closes. Chromium fixture playback timing, mobile layout, axe and stubbed lifecycle tests passed; browser speech may impose its own limits and live PCM calls are unchanged. Real provider audio and physical listening are not verified. | Account 1 owns persistent settings; request an approved numeric preference and migration. Account 3 owns provider paths. |
| Landing | **Not verified in this iteration.** Existing routes and public assets retained. | Inspect product claims, mobile navigation and keyboard behavior. |
| Onboarding | **Partially verified.** `first-steps.tsx` announces progress and guidance together; mobile browser checked Next, Back and focus restoration on Dismiss. | Verify all remaining actions, signed-in setup and storage failure. |
| App shell | **Partially verified.** Prior browser runs found zero axe violations on home at 375/768 px and on GPT wrapper; selected rail styling and Social landmarks corrected. | Retest keyboard, touch and zoom with current changes and across actual account states. |
| Secondary surfaces | **Partially verified.** Plugins and embedded Social had zero axe violations in dark and light in the preceding session, after hydration and actual navigation. | Actual provider connections and calls were not exercised. Account 3 owns integration behavior. |

## Tool-flow trace and unresolved questions

`command-app.tsx` records incoming events with `applyToolEvent` and passes scoped rows into `ChatPane`; `RunActivity` renders status, detail, elapsed time and optional audit links. The presence of a timeline does not establish that every provider can invoke a tool or that approval and result recovery work end to end. Test a real approved read and a permission-gated operation without performing unapproved writes.

## Boundaries and environment

The remote has no `visuals/global` branch in the `git ls-remote` results at inspection. Arena fixes the current working branch; all changes remain on it, and Account 1 is the integration authority. No subagent or model-selection interface is exposed in this session; parallel tool calls are used without claiming specialist agents. No deployment or cross-account merge performed.
