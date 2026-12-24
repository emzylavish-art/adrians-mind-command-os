# Account 1 integration check — current Account 4 branch

This is a review prompt, not a claim that Account 4 has been merged into main or deployed. The older `INTEGRATION-CHECK-2026-12-18.md` describes a previous, merged phase and should not be used as proof for the current branch.

```text
Account 1: please review the current Account 4 work on
arena/79e33edb-adrians-mind-command-os through commit ab5ef33 (or its actual
newer head if the branch has advanced). Work in your own authorized checkout and
follow your branch rules; do not merge, deploy, or assume this branch is already
in main. Report the exact commit(s), commands, results, skipped checks, and any
conflicts. Do not represent mocks or local tools as live provider execution.

1. Compare the branch against your intended integration target and review the
   Account 4 audit, separate Chat, Work/Build, Intelligence, Speak, visual,
   and continuation documents. Check the architecture budget, especially
   command-app.tsx (file <= 10,380 lines; largest function <= 9,180).
2. Run typecheck, architecture, targeted Account 4 scripts, the full test suite,
   and the production build sequentially where resources require it. Report actual
   results rather than using a historical count as a required expected result.
   Account 4's clean `npm test` at ab5ef33: 4,528 tests, 4,522 passed, six skipped,
   zero failed/cancelled. Production build passed at ebb7e60 with existing bundling
   warnings. Neither result proves external service operation.
3. Review the shared draft/queue behavior and storage-failure recovery; confirm
   account and conversation isolation, touch/keyboard access and narrow layouts.
   Check the Work queue separately; Account 4's browser storage-failure probes used
   New chat queue, not an actual Work or synced device queue. Queue removal/reorder
   storage failures now show an alert, but moving a queue item to a draft is not
   atomic across queue and draft/attachment storage; approve a shared persistence
   contract before claiming durable recovery.
4. Verify Speak playback and interruption on supported real devices, with actual
   output and a real provider where authorized. Account 4's PCM and recorded-audio
   browser probes were silent/muted, and exceptional cases used stubs. Recorded
   playback now distinguishes interruption and stops when muted; test this in the
   full app and confirm device behavior. Live PCM rate is unchanged.
   Account 1 owns the approved account-scoped numeric playback-rate preference,
   validation and migration from slow/natural/brisk; check the newer pace and
   microphone activation partial-save warnings with session-only storage. The current 0.75–3× selector
   is temporary and intentionally does not introduce a new persistence contract.
5. With valid authorization and Account 3 support, exercise a model-selected tool,
   connector read, approval/denial, failure and per-call receipt attribution; test
   a real Work worker and Nuance call. Intelligence's saved-server-pass UI now
   gates unconfirmed outcomes only in the mounted session; Account 3 should supply
   an owner-bound operation reference and authoritative recovery contract. Account 4
   verified a local notes tool and mocked call/worker states, not those live services. Repeated tool receipts need
   call-level correlation from Account 3. Review the source-observed duplicate Notion
   request turn and design a single pending turn without losing approval or failure
   states. Build outcomes with execution evidence
   and malformed/contradictory completion status need an authoritative outcome
   contract before they can be represented reliably as completed vs failed. Review
   Work companion checking/unavailable/reported-online presentation and stale-response
   guards, including the block on an implicit default runtime when status is
   unknown; browser testing used mocked status, not a paired PC. Review Git
   single-flight, project-scoped results, uncertain mutation warnings and
   the session-only acknowledgement gate; browser checks used mocked endpoints. Review terminal approval
   single-flight, exact-command checks, uncertain outcome warnings, acknowledgement
   gate, project-generation binding and session-only
   approval reference. Project-switch races were handler-tested, not live. They do not
   survive reload or establish cancellation. Account 3 should supply a
   durable, owner-scoped operation lookup/reconciliation contract; UI dismissal or
   a lost response is not proof that a dispatched terminal command stopped.
6. Review the existing TanStack client import-protection warning in the chain
   agent-request → operator-tools → github-turn → durable-oauth.server with
   Account 3, and the separate desktop-update public URL warning. Do not interpret
   the warning as proof of a live exploit or silently move backend ownership.
7. Leave dashboard/nexus/3D work to Account 2 and backend execution, adapters,
   provider routing and OAuth to Account 3. Record actionable dependencies and
   distinguish verified behavior, untested assumptions, and blockers.
```

Coding-session close follow-up: review the Work session reference and uncertainty gate. A server close response is not process-exit evidence; a missing registry entry does not prove exit. While the close is pending or unconfirmed, the local gate blocks Build submission and another close until acknowledgement; acknowledgement is not reconciliation and the gate is not durable across remounts. Account 3 needs an owner-bound durable process-exit/reconciliation and safe continued-use contract. Verification was mocked, not a real runtime close.

Notion Chat follow-up: review early recording of the user request and assistant-only completion/retry, including cancellation and persistence in the original conversation. Operator now passes an explicit conversation ID when available; a deleted target is refused. Tests used extracted handlers/mocks, not a live Notion connection or real write. Check the existing workspace persistence and Account 3's operation recovery contract under real authorization.

Speak overlap follow-up: shared output clock now remains active while either live PCM or recorded HTML audio is active; ending one does not imply all audio ended. Browser evidence used muted silent WAV/PCM, not a provider or physical listening. Overlap remains possible and live PCM mute behavior is unchanged; verify intended arbitration and live-call semantics with the owning voice/runtime integration.

Runtime refresh follow-up: verify a selected PC/worker remains visibly identified if the next status response cannot confirm it, and that a task without a selected file cannot dispatch under that stale selection, including with a named branch. Selected-file routing remains governed by existing behavior and needs real paired-worker testing. Current evidence uses mocked status only.

Chat local tool recheck at `807ddc0`: auth-disabled 375px Chromium ran local `search_notes` with an empty result and receipt, then denied `run due schedules` and saw a cancelled timeline and “Nothing ran.” This does not verify a model-selected tool, external connector, approved mutation or production authentication. Account 3 should verify those authorized paths and resolve the existing client/server import-protection warning.

Intelligence local-queue follow-up: review preservation of a refused goal, stale-agent identification, synchronous duplicate guard and unconfirmed-outcome acknowledgement. The success result is an in-memory queue admission, not proof of persistence or execution; Account 1 owns persistence and Account 3 owns durable execution/reconciliation. The browser fixture intercepted all API POSTs and did not run a worker.

Intelligence task-status follow-up: confirm that external-step waits and cancellation-requested records remain visible in the open-record count and are not treated as confirmed completion. Browser verification used seeded local records and intercepted API POSTs, not live remote states.

Paperclip status follow-up: review latest-request and owner-generation guards, response validation, and the manual refresh failure state. A connected status is a past health-check report, not proof of current reachability. Verification used mocked handlers and static rendering, not a real Paperclip instance or mobile interaction.

Paperclip mobile follow-up at `2c4ef7d`: intercepted service-function response plus delayed failure verified that the previous report disappears during checking, unconfirmed failure is visible and retry remains available at 375px; axe zero/no overflow. This is not a real service health check.

Speak cancellation follow-up: simulate `speechSynthesis.cancel()` throwing during active browser playback and speaker toggle. The active-scope path warns cancellation is unconfirmed and avoids reporting a muted successful playback; tests use injected synthesis, not hardware. Review scope-change notification/recovery and live PCM mute separately; neither physical silence nor live-call mute is established.

Chat connections follow-up: previously hidden right-rail details are now reachable in Chat settings, including MCP checking, sign-in, unavailable and no-connected-server-reported states. Verify list-to-handshake semantics with Account 3 and a real authorized MCP server; fixture 503s only exercised failure UI and fallback at 375px and 1440px (axe zero/no overflow). Placeholder negatives with no source are still not displayed.

Work coding browser follow-up: panel navigation is now read-only, starting is explicit, start/close/status share a single-flight guard, malformed/lost outcomes require acknowledgement, and only the expected same-origin frame is embedded. The status endpoint reports its current registry, not durable process-exit proof; checking status does not remove uncertainty. Mocked mobile verification only; Account 3 should review process identity/reconciliation and remount durability before treating the gate as authoritative.

Work task indicator: the editor panel now uses the last reported job state rather than a green settled icon for absent or failed jobs. Check live worker state transitions and process-exit semantics separately; simulated tests are not live execution evidence.

Speak gain follow-up: mute/volume callbacks now set shared gain synchronously, and changing settings no longer restores full gain during effect cleanup. Real AudioContext with silent PCM in mobile Chromium held gain at zero; PCM continued and may resume when unmuted. No physical/provider audio tested. Review gain reset when Speak closes or hands off to a live overlay, and define the mute lifetime contract before claiming a live-call stop.

Notion status follow-up: review owner/disconnect epoch and request-generation guards, retry invalidation, and queued state-updater scope checks. Simulated races cover stale status/failure, owner switch and unmount; no actual OAuth disconnect, account switch or live Notion check was performed. Server-side OAuth remains Account 3's responsibility.

Chat activity follow-up: verify the Chat settings disclosure at mobile and desktop widths; it separates the current chat's tool status from workspace-wide audit entries and bypasses the old two-line evidence clamp. Local `search_notes` and audit visibility were tested, not connected/model-selected tools or third-party execution.

Intelligence receipt follow-up: review EVE's account receipt checking/sign-in/unavailable/empty distinctions and delayed-list merge. Mobile 500 state was intercepted, not a live store; desktop and real account receipt writes remain to verify. No in-place list retry was added.
Receipt follow-up supersedes the prior no-retry note: unavailable checks can now be retried in place; intercepted mobile failure-to-success tested, not a live store. Full suite at `fdf263a` exposed an outdated 403 source assertion, now updated; rerun the full suite on the follow-up commit before integration.
Desktop receipt retry was subsequently checked at 1440×900 with intercepted responses, axe zero/no overflow. Full `ed69762` suite passed 4,585 of 4,591, six skipped. Chat copy follow-up distinguishes incomplete and original message copy feedback; mobile fixture used a mocked clipboard, not a physical clipboard or provider interruption.
Speak follow-up: Voice settings now displays its status in the sheet instead of behind the CSS-hidden stage, and style save failure/session-only storage is reported accurately. Mobile browser used injected storage failure; physical audio/provider and actual account persistence remain unverified. Clean `1ca7fb8` full suite passed 4,588 of 4,594, six skipped; its build passed with warnings and was not deployed.
Emergency-stop follow-up: verify the Speak stop button continues to request local/server protection despite independent cleanup exceptions, and that its notice does not claim physical silence. The app-level local gate survives a throwing voice stop; mocked mobile exercised browser cancellation failure with POSTs intercepted, not real microphone/audio or server cancellation. Full `0a14ee4` suite passed 4,590 of 4,596, six skipped.
Voice cleanup follow-up: review independent playback/mint/session shutdown attempts and preservation of the session reference/listening state on a synchronous close exception. Extracted fixtures and a mocked mobile failure were used; real mic, remote stop and physical silence are unverified. The clean `2ebe948` suite passed 4,593 of 4,599, six skipped.
Work debugger follow-up: review owner-bound, generation-scoped capability checks, malformed/failure presentation and retry. Mobile verification used intercepted 503 and success responses, not a real debugger or account switch. Clean suite at `3f1cb9a` passed 4,595 of 4,601, six skipped.
Chat now remounts by owner, clearing transient actions and invalidating pending copy feedback; actual clipboard writes already dispatched cannot be canceled. Only extracted cleanup tests, not a real account switch, verified this. At 1440×900, mocked Chat copy, Work debugger retry and Speak settings status checks each had zero axe violations/no overflow. Clean `0ed8bf0` suite passed 4,599 of 4,605, six skipped; its build passed with warnings, not deployed.
Speak close follow-up: verify video/audio cleanup failures cannot block the close/stop request or be reported as confirmed stopped; a failed track keeps its stream reference while mounted and shows an unconfirmed-shutdown warning. Browser evidence used a canvas stream with a throwing mock, not a real camera/mic or remote session. Clean `d43472b` suite passed 4,600 of 4,606, six skipped.
Speak personality selection now describes an in-memory chat change and separate workspace saving, or says no active chat was changed; callback fixtures do not prove persistence. Desktop 1440×900 canvas/mock-track close-failure check passed axe/no overflow; no physical camera. Clean suite at `f7c71ef` passed 4,606 of 4,612, six skipped.

- Verify Speak return from actual BFCache and device/remote termination with authorized real hardware and sessions; a local cleanup exception leaves an in-memory review gate, and acknowledging it is not a shutdown confirmation. Coordinate durable reconciliation with Account 3 if needed.

- Queue edit follow-up: verify close/Escape retention and explicit save/cancel in Chat, Work and transferred-device queues, including concurrent removal/claim and remount. Mobile/desktop checks covered only local New chat. Cross-field queue-to-draft persistence remains an Account 1 contract dependency.
- Queue conflict follow-up: mounted editor preserves copyable text after a simulated claim/removal and refuses a save if its displayed item changed; verify actual cross-tab/device concurrency and durable recovery separately. There is no atomic compare-and-swap or remount persistence for the edit buffer.
- Full `df150ec` suite: 4,621 passed of 4,627, six skipped, no failures; production build passed with warnings. This is not proof of authenticated external tools, provider execution or physical media shutdown.
- Saved MCP status: review Chat and Connected center wording with a real authorized server and after a failed list or stale handshake. The backend `mcpList` currently catches failures as `{ servers: [] }`, so Account 3 must provide a typed list failure and handshake freshness before a confirmed empty/live indicator is justified. Mobile/desktop fixture checks were not real MCP calls.
- Full-app mock follow-up: Chat settings and Plugins show fixture saved readiness as unverified, and Plugins treats a fixture empty response as unresolved, at 375px and 1440px (axe zero/no overflow). `943d226` full suite passed 4,624/4,630, six skipped; build passed with warnings. Validate real handshake and list failures with Account 3.
- Speak interruption requests session stop independently of browser and server dictation cleanup and blocks frame attachment while local shutdown is unconfirmed. Validate with a real microphone, browser dictation and BFCache; current evidence is callbacks and synthetic page events, not physical or provider shutdown.
- Full suite at `5f81c8d`: 4,628 passed of 4,634, six skipped, no failures; production build passed with warnings. Device shutdown, real BFCache and authenticated MCP remain independent integration checks.
- Browser speech retains an unconfirmed recognizer after both stop requests throw and ignores late results. Server-backed dictation now separately invalidates pending capture and requests cancellation on page interruption. Fake and synthetic tests are not physical mic or BFCache verification; do not claim all capture has stopped.

- Recheck server dictation interruption with real microphone and authorized transcription: pending permissions, active recording, pagehide/return, owner change, failed stop, and already-dispatched STT. Constructor-failure, emergency-stop and disable cleanup have injected-test coverage only. Never interpret a stop request as independent device or remote silence confirmation.
- Also test disabling dictation and emergency stop during pending permission, active browser/server capture, and cleanup failure. Both capture paths are now requested independently; actual device silence and remote cancellation still require external evidence.
- Exercise failure after microphone acquisition (unsupported/throwing MediaRecorder or MIME detection), including a track that cannot be stopped. Cleanup now attempts every track and retains the handle on failure; injected tests are not evidence of physical device shutdown.
- In Chat Connections, verify Notion reported setup does not imply present page access; check disconnected, unconfigured and status-unavailable states. Backend freshness and authorization evidence remain Account 3 dependencies.
- Verify approval confirm/deny/dismiss race and emergency-stop timing against real account-backed tools. The local approval UI now claims a pending decision once and checks the immediate local halt state; this does not deduplicate already-dispatched backend operations. A local schedule check request is not evidence any schedule was queued or executed.
- Test a prepared Notion append after disconnect/reconnect (including the same workspace): the old UI approval now refuses dispatch when its captured connection epoch changes. Server-side durable operation binding and reconciliation remain separately required; the callback fixture is not a live Notion test.
- Verify Work-to-Intelligence handoffs for missing, queued, running, cancellation-requested and timeout states. Those now say outcome unconfirmed; terminal reporting and any remote runtime reconciliation still require authoritative worker evidence.
- Check EVE receipt recording failures, malformed responses, delayed lists and account switches against the real store. The UI now retains replies and warns that receipts may be incomplete, but test fixtures do not prove recording, reconciliation or owner isolation in the backend.
- Include late proposed-receipt responses after another EVE question, owner change and unmount in real-store integration checks. The UI observes these writes without delaying answers, but callback tests do not establish backend persistence or cancellation.
- Connection Center defaults for Google Docs, web search, Voice, MCP and local computer are explicitly unverified when no evidence is supplied. Check Account 3's owner-scoped live status contracts before substituting actual connection or availability states; a key alone is not a successful session.
- Test recorded read-aloud speed clamping, setter failures and actual audible behavior on supported browsers/devices. The UI warns when a rate change cannot be confirmed; restoring the prior value is only attempted. Separately review `stopHtmlAudio()` failure handling before claiming physical silence or reliable detached-player cleanup.
- Hosted Build direct responses with execution evidence but no validated job are conservatively stored as `unconfirmed` by the frontend, even if `ok` is true. Account 3 should specify a discriminated authoritative completion versus session-accepted contract and reconcile uncertain dispatches; test recovery and Chat return only after that contract exists. This status is client recovery metadata, not a worker status.
