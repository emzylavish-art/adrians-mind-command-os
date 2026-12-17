# Remaining loose ends

Dated 2026-11-15. This is not a PASS list. Issue 48 stays OPEN. Blueprints 92, 93, and 94 stay open. A local screenshot does not close a question that asks for a higher proof.

## Diff against the reference recording

The reference is `/home/ubuntu/upload/ScreenRecording_11-12-202611-45-06AM_1.mp4`, a phone recording of about 2 minutes 48 seconds. It does not show Eve. It shows another app's phone interface: a chat sidebar with Library, Projects, Plugins, Scheduled, Explore, pinned threads, and Chat; a General screen with language, spelling, haptics, an Intelligence model switch, suggestions, and web search; a Remote control screen; a Customize Grok screen; an account and settings sheet with appearance, haptics, notifications, and widget; and an app switcher.

The new proofs are Eve stage shots, not that phone interface:

- `proof/eve-body-finished.png` is a procedural clothed figure. It is not in the recording, and it is not a completed sculpt.
- `proof/eve-body-blink-proof.png` shows both eyes closed on the saved face. The recording has no blink proof.
- `proof/eve-body-turn-proof.png` shows the back of the head after a full turn. The face plate is not floating in front of the camera.
- `proof/eve-body-full-turn.png` shows the plate edge still on the skull at a three-quarter turn. It still reads as a card on a ball.

Those shots do not match the recording's settings, sidebar, or phone layout. They also do not satisfy a finished-person requirement.

## Failed sculpt rebuild, same day

A sphere-UV wrap put the face on the forehead. A cylindrical bend still showed a card edge on the three-quarter turn. Seating the plate on the skull hid the face inside the head. The readable plate is back, and it still reads as a card. A hem band floated in front of the legs and was removed. The hem still points. The hands are still blocks. The legs are still tapered tubes. The latest blink shot does not cover both eyes. These proofs do not pass.

## Hard split

The nine bots can close only local preview work: shared memory, the four hosted actions after that exact approval, department routing, and a refusal for mouse, keyboard, and browser. They cannot close the sculpt from this failed pass.

Blocked without a Windows installer, desktop control, HyperFrames, a local model, or a production deploy: the installer, mouse, keyboard, browser pointer, Windows files, a HyperFrames render, a local model download, production Postgres, Paperclip, OAuth, a production deploy, a signing key, and any paid service. Blueprint 92 still has 431 open IDs. Blueprint 93's audit loop was not run. Blueprint 94 is not finalized. Issue 48 stays OPEN.

## What the local preview has shown

Speak can show the saved face and cannot press the stop. In-tab recording ends when the tab closes. The four hosted actions run only after that exact approval, and halt blocks them. Typing to Eve changes her own stage background and does not touch a Windows desktop. Nine department bots share one memory and the same four actions. Sixteen fleet tests passed. Stage 0 tools were evaluated and not installed. Hatchet stays blocked by a security advisory.

None of that closes the ledgers below.

## Blueprint 92

The question blueprint has 431 extracted IDs and no PASS ledger in the repository. Every group remains open: XQ 40, INT 35, BLD 28, CHT 28, EVE 25, KIM 25, HUC 22, IGN 19, SPK 17, AGT 16, RSC 16, INF 15, JOU 15, PRJ 15, FIL 14, MEM 14, PRV 14, XCT 14, NTA 13, BRW 12, UIX 12, SET 10, MOB 9, INV 2, KC 1. Gate 10 is not met. A lower local screenshot does not answer a higher proof level.

## Blueprint 93

The audit loop was not run as a full inspect, click, screenshot, verify, repair, and regression pass. There is no second independent review. It stays open.

## Blueprint 94

Finalization is not done. Custom MCP is not proven as an owner-usable add, authenticate, discover, and invoke flow. Official logos were not re-verified against the recording. Responsiveness, production acceptance, and the core workflows in that blueprint are not closed.

## Issue 48

Still OPEN. It still asks for production Postgres, Paperclip, provider adapters, MCP, connected services, a finished avatar, the graph, OAuth, all controls, and a production deploy of one commit. This pass did not deploy and did not check those gates.

## Eve sculpt, still open

The body is a lathe dress over tapered legs, with block hands, a circular face plate, and a hair cap. Both eyes can close. A full turn keeps the plate parented to the head. That is not a completed sculpt. Do not mark the Eve questions PASS from these shots.

## Blocked without a machine, a purchase, or a deploy

Windows installer. Desktop mouse, keyboard, and browser control. Files on the Windows PC. Microphone after the tab closes. HyperFrames render. Local model download. Production deploy. Signing key. Paid services. Manuals for software that does not exist.

## 2026-12-16 Reconciliation (against current source & `proof/pdf-cross-check.md`)

This note updates stale Nov 15 phrasing without closing any gate that still lacks real-world proof:

- **Speak face visibility (resolved in current source):** `src/components/mind/speak-stage.tsx` does not render an avatar, face plate, or Three.js canvas during a Speak call; the face stays on the Intelligence layer as specified by `proof/trust-boundary-brief.pdf`.
- **Owner-only emergency stop (resolved in current source):** `src/components/mind/owner-flow.tsx` states and enforces that EVE cannot press or clear the emergency stop; server mutations reject non-owner actors (`403`).
- **Four Roadmap phases (`proof/build-order-roadmap.pdf`):** Full code, policy guards, and local sandbox/HTTP proofs are recorded in `proof/pdf-cross-check.md`. `src/lib/mind/build-acceptance.ts` now separates explicit `hubMode: "dry-run"` from `hubMode: "live"` (using `src/lib/mind/ai-hub-live-adapter.ts`) so a dry-run is never confused with a live Grok reply proof.
- **Massively parallel evolution coordinator (added in `team/`):** `team/evolution_teams.json`, `team/evolution.py`, and `team/test_evolution.py` register all 16 specialist engineering teams, schedule disjoint conflict-free parallel waves, enforce token budgets and zero-fake-pass verification gates, and compute EMA outcome learning metrics.
- **Wave 11 security/reliability/layout hardening (2026-12-17, PR #137):** Audited `src/routes/api/` (`93` files: `0` missing `nosniff`, `0` raw `request.json()`, mutating handlers protected via `assertSameOrigin`, `decideFetchSite`, or bearer/device/cron auth), `src/lib/mind/kimi/`, `src/lib/mind/pairing/`, `tools/voice-clone-server/app.py`, `tools/rea/rea.py`, and `src/components/mind/workspace-layout.css`. Hardened `coding-search-bridge.server.ts` (loopback remote check, `Origin`/`Sec-Fetch-Site` CSRF guard, `16 KB` body limit with `413`, unified `sendJson` with `nosniff`/`no-store`), `shell.server.ts` (`timingSafeEqual`, expired pending map pruning, rejecting `-`-prefixed and `.lock` branch names), `hosted-files.server.ts` (backslash path normalization, broken-symlink resilience via `throwIfNoEntry: false`, `1 MB` search read cap), `build-store.ts` (blank `ownerId` guards, strict HTTPS `URL` check rejecting embedded credentials), `file-receipts.ts` (`safeRelativePath` inside `try`), `web-browser.server.ts` (quote-escaped iframe token), `coding-extensions.server.ts` (`shellQuote` + TOML string escaping), `coding-plugin/hooks/record.py` (`64 KB` stdin cap + `120`-char field caps), `build-acceptance.ts` (HTML-escaped preview greeting, `nosniff`, `AbortSignal.timeout(5_000)`), `fleet.ts` (`crypto.getRandomValues` fallback), `pairing/pairing.server.ts` (removed spoofable client `body.attemptKey` rate-limit bypass), `pairing/store.ts` (`0o700` dir / `0o600` temp file mode), `media/storage/http.ts` (stale rate-limit map pruning), `routes/api/mind/{build,kimi}/terminal.ts` (`400` on `>500`-char commands instead of silent truncation), `tools/voice-clone-server/app.py` (strict `voice_id` regex on `DELETE /voices/{voice_id}`), and `tools/rea/rea.py` (skip symlinks and non-regular files). Compacted `@media (max-height: 480px)` layout in `workspace-layout.css` (compacted `.chat-route-indicator`, `form.thread-composer` `padding: 6px 8px`, `max-height: min(42vh, 8rem)`, sticky right `.composer-send`) to address `browser-zoom`, `browser`, and `webkit-layout` failures at 200% zoom (`706f856f` passed `21/31` checks before this push). Added/updated tests in `os-cycle8-a11y-security.test.ts`, `shell.server.test.ts`, `build-store.storage.test.ts`, and `tools/rea/test_rea.py`.
- **Wave 12 Python/OAuth/media hardening (2026-12-17, PR #137):** Hardened `team/oauth.py` (HTTPS-or-loopback redirect URI validation rejecting `javascript:`/embedded creds/fragments, strict HTTPS issuer validation, expired auth-code pruning, `hmac.compare_digest` on refresh-token hashes and PKCE challenge comparison), `team/mcp_http.py` (`X-Content-Type-Options: nosniff`), `team/provider_router.py` (`_NoRedirect` handler so 3xx redirects cannot forward provider bearer keys), `tools/voice-clone-server/backends/{qwen3_tts,pocket_tts}.py` (`shutil.which("ffmpeg")` resolution + `-nostdin -protocol_whitelist pipe`), `src/lib/mind/media/imagine-http.ts` (streaming byte-capped request body reader preventing unbounded chunked memory growth), and `src/lib/mind/fleet.ts` (removed unused `scheduleRecovery` import warning). Added regression tests in `team/test_oauth.py` and `team/test_provider_router.py`. Verified `169/169` `team/` Python tests, `275/275` `media`+`fleet` Node tests, `py_compile`, `eslint` (`0` err / `0` warn), and `typecheck` (`0`).
- **Wave 13 TS/CI hardening + `browser-zoom` root-cause fix (2026-12-17, PR #137):** Hardened `src/lib/mind/kimi/hosted/acp-client.ts` (`mcpServersFor` rejects symlinks/path escapes via `lstatSync`+`realpathSync` and validates HTTPS URLs without embedded creds), `src/lib/mind/media/storage/http.ts` (`haltIsOn` fail-closed emergency-stop gate on upload), `src/lib/mind/kimi/build-store.ts` (atomic `writeFileSync`+`renameSync` with `0o600`), `src/lib/mind/kimi/hosted/shell.server.ts` (replaces hardcoded `/tmp/adrian-build-checkpoints` with `ADRIAN_BUILD_CHECKPOINTS || localDataPath("adrian-build-checkpoints")` + symlink checks), `src/routes/api/mind/kimi/terminal.ts` (logs hosted terminal requests/outcomes to Permission Center), and `src/lib/mind/pairing/transport.ts` (rejects embedded URL credentials). Restored `channel: "chromium", headless: true` in `scripts/visual/browser-zoom.mjs` (matching `origin/main` which passes `browser-zoom` on `ed7a27df`; PR commit `cb0e8b0a` had switched to `headless: false` without `xvfb-run`, causing instant 9–12s CI failures) and SHA-pinned the remaining `@v4` actions in `.github/workflows/candidate-browser.yml` (`browser-accessibility`). Fixed the `browser` + `webkit-layout` CI regression in `scripts/visual/chat-layout.mjs:171` (stale label `"Persona instructions"` removed when PR #102 replaced the inline textarea with `ConversationStyleSettings`, now `"Personality and behaviour instructions"`) and added the missing `<label htmlFor="thread-custom-personality">` on the legacy custom-style textarea in `src/components/mind/conversation-style-settings.tsx`. Verified `177/177` Node tests (`42` suites including `fixture-states` & `accessibility-guardrails`), `eslint` (`0` err), `typecheck` (`0`), `check:architecture` (`ok: true`), and `build` (`5.94s`).
- **Still OPEN / BLOCKED (not claimed done):**
  - PR `#137` merge, Supabase migrations `0038`–`0043`, and live Vercel production deploy. On commit `adc835ae`, `23/30` checks passed (including `runtime`, `android-native-vault`, `desktop-native-vault` ×3, `desktop-relay`, `unit-tests (0..3)`, `build`, `typecheck`, `lint-report`, `migration-rehearsal`, `script-tests`, `python-contract`, `repo-gates`, `apex-engineering-gate`, and `Vercel Deployments – Adrian`). `ios-app-build` and `ios-native-vault` passed on `44d624da` and failed on `adc835ae` solely due to GitHub Actions macOS arm64 runner capacity (`"The job was not acquired by Runner of type hosted even after multiple attempts"`). `browser-accessibility` hit the `45m0s` single-runner timeout and is now sharded into 2 parallel viewport groups (`large`: `desktop,tablet`; `small`: `mobile,narrow-mobile`). Remaining Playwright checks (`browser`, `browser-transitions`, `browser-zoom`, `webkit-layout`) still return only `"Process completed with exit code 1."` here because Actions logs/artifacts return `EOF` in this sandbox and no local browser binaries are installed.
  - Phase 2 live Grok reply proof on production credentials (`XAI_API_KEY` not set here).
  - Phase 3 live hosted Build worker execution (dedicated Linux worker host / rootless runtime not provisioned yet).
  - Phase 4 live paired Windows PC proof (HP EliteBook not paired; `windows-acceptance.mjs` reports `BLOCKED` off Windows).
  - Held "After these four" items (Windows installer, startup tray, HyperFrames render, glass redesign, department agent third-party installs, GitHub tool sweep), Issue 48, Blueprints 92–94, and the Eve sculpt remain OPEN.

