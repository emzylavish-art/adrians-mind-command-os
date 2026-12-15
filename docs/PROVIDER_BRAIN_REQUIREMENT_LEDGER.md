# Adrian's MindOS Provider Brain — requirement ledger

**Specification:** Adrian's MindOS Provider Brain Blueprint v1 (30 sections, four operational decisions, Section 29.5).
**Implementation branch:** `feat/provider-brain-blueprint`
**Release boundary:** implementation-only. No live provider credentials, production connections, app integration, merge, or deployment were authorized.

Status vocabulary:
- **Implemented in standalone runtime** — executable code and regression tests exist on this branch.
- **Implemented with host boundary** — the protocol/contract exists; a native/cloud/app host must supply the operating-system or network capability.
- **Intentionally excluded** — the source blueprint's browser-session capture or anti-detection behavior is not implemented; official API/CLI paths are used instead.

| Spec | Requirement | Evidence / status |
|---|---|---|
| 1 | Provider-neutral `BrainModule`, five outputs, wake/sleep/healthCheck/destroy | **Implemented in standalone runtime.** Contract and lifecycle in `provider-brain.ts`; fresh probe required before dispatch. |
| 2 | Per-provider encrypted vault, device-only key, biometrics, backup, migration | **Implemented with host boundary.** AES-256-GCM vault, schema-version migration, atomic file writes, Keychain bridge contract, biometric failure guard, Argon2id parameter contract and backup import/export. Native Keychain/biometric bridge and production Argon2id engine remain host work. |
| 3 | Fresh capability probe, plan/quota/surface detection, distinct failure states | **Implemented with host boundary.** API model catalogue probes and typed health/failure states exist. DOM selectors and WebView plan-badge probes are intentionally not used. |
| 4 | Per-provider risk tiers, auto-allow/ask-first/deny, session decisions, standing rules, unknown bucket | **Implemented in standalone runtime.** High-risk auto-allow is supported only when explicitly configured; default is ask-first. Unknown always asks. Session overrides and versioned standing-rule promotion/rollback are tested. |
| 5 | GPT, Gemini, Claude Code, Kimi and local model adapters | **Implemented with host boundary.** Official API adapters exist for OpenAI, Gemini, Anthropic API, Groq, OpenRouter, Kimi and Ollama; Claude Code uses an injected official CLI runner. No live credentials or sessions are configured. WebView cookie capture is intentionally excluded. |
| 6 | Off-device executor, isolated execution, short-lived secrets | **Implemented with host boundary.** Signed executor receiver and per-task dispatch exist. Docker/ECS image, headless-browser host and scale-to-zero deployment are not installed. The executor does not import provider cookies or export OAuth tokens. |
| 7 | Signed WebSocket transport, heartbeat, replay, kill priority, vault deltas | **Implemented with host boundary.** WSS-first client, 15-second heartbeat, rotating device-token handshake, HMAC envelopes, sequence binding, 60-second replay and encrypted vault-delta contract are tested. Production WebSocket server and token service remain host work. |
| 8 | Server-side scheduler, jitter, cap-aware routing, local timezone | **Implemented with host boundary.** Scheduler tick, timezone anchoring, ±15% jitter and quota-aware routing exist. Automation connector registration and persistent hosted worker activation are intentionally deferred. |
| 9 | Per-call costs, executor costs, configurable daily ceiling | **Implemented in standalone runtime.** Currency validation, preflight quote, atomic reservations, separate executor cost and local-day accounting are tested. Accurate pricing depends on owner-configured model rates. |
| 10 | Diff application, test verification, dead-letter on failure | **Implemented with host boundary.** Shadow/real verifier interface and local/staging-only provisional result exist. A working-copy adapter and real 5090 verifier are not connected. |
| 11 | Vault as source of truth, multi-device sync, last-write-wins | **Implemented with host boundary.** Deterministic timestamp/device conflict resolver and encrypted owner-scoped runtime snapshot persistence exist. Live phone/executor sync transport is not connected. |
| 12 | Full dry-run harness and opt-in live smoke | **Implemented with host boundary.** Scripted mock adapter and regression tests cover success and failure states. Daily live smoke remains disabled until an owner explicitly enables it and provides supported credentials. |
| 13 | Retry modes, full dead-letter context, no silent drops | **Implemented in standalone runtime.** Same-provider exponential backoff, reassignment, manual park, context capture and retry outcomes exist. Dead-letter state can be included in encrypted snapshots. |
| 14 | Per-provider mutex, cross-provider parallelism, queue-time estimate | **Implemented in standalone runtime.** Keyed mutex and queue depth/estimated wait exist; locks are independent by provider. |
| 15 | Five-minute approval timeout, default deny | **Implemented in standalone runtime.** One-use owner/task-bound approval receipts expire to deny and cannot be replayed. |
| 16 | Versioned vault migration, fail closed | **Implemented in standalone runtime.** Sequential pure migration chain and re-encryption to configured current schema; missing/invalid migration refuses load. |
| 17 | Session policy, standing rules, unknown classification | **Implemented in standalone runtime.** Session-only overrides, explicit versioned promotion and unknown ask-first behavior are tested. |
| 18 | Hard kill switch, preserve partial state, manual recovery | **Implemented with host boundary.** Abort signals, audit entry, dead-letter parking, persistent active state and manual-review recovery exist. Physical shake/hardware gesture is a native UI integration. |
| 19 | Cost circuit breaker | **Implemented in standalone runtime.** Paid routing stops at projected 90%; 100% ceiling state is exposed; daily reset follows configured timezone. |
| 20 | DOM break vs outage vs auth-expired recovery | **Implemented with host boundary.** API transport/contract/challenge classifications and separate recovery states exist. DOM-specific recovery applies only if a supported DOM adapter is later supplied. |
| 21 | Session replay and compressed snapshots | **Implemented with host boundary.** Compressed audit export/import, task replay and retention exist. Provider DOM snapshots/video scrubbing require a supported browser adapter and are not captured by this branch. |
| 22 | Moving-average rate-limit prediction and pre-rotation | **Implemented in standalone runtime.** Quota sample predictor and under-20% rotation signal exist; provider-specific historical quota readers depend on API support. |
| 23 | Prompt-injection defense and Argus adapter corpus | **Implemented with host boundary.** Inbound heuristic filter blocks common instruction override/exfiltration patterns; provider outputs are filtered. Full Argus corpus and independent adversarial review remain outstanding. |
| 24 | Encrypted vault backup to Notion/GitHub on schedule | **Implemented with host boundary.** Encrypted export/import and KDF contract exist. Production Argon2id implementation and scheduled Notion/GitHub delivery are not enabled. |
| 25 | Device-local timezone math | **Implemented in standalone runtime.** IANA timezone schedule conversion is tested, including Lagos timezone use. |
| 26 | Notification priorities and escalation | **Implemented with host boundary.** Normal/escalated/silent/critical priority mapping exists. Native notification delivery and escalation channels are not wired. |
| 27 | Local 5090 model slot and propose/verify role | **Implemented with host boundary.** Ollama adapter slot and separate executor-cost accounting exist. The 5090 endpoint/hardware is not connected. |
| 28 | 30-day retention, pinned evidence preserved, vault never auto-purged | **Implemented in standalone runtime.** Audit retention and pinning exist; vault files are outside automatic audit purge. |
| 29 | Configurable fallback chain | **Implemented in standalone runtime.** Per-task fallback order is supplied to the owner-scoped router. |
| 30 | Reference repositories and future adapter onboarding | **Implemented with host boundary.** Provider addition checklist exists. No third-party repository was blindly forked or vendored; any future dependency requires license/security review. |
| 29.5 | Shadow verifier, three outcomes, staging-only provisional work, daily digest, seven-day escalation, 5090 transition | **Implemented with host boundary.** Static verifier and provisional review ledger implement pass/fail/unverified, daily digest, seven-day overdue blocking, and real-verifier release gate. Actual parsers/linters, 5090 parallel-run and seven-day agreement measurement remain host work. |

## Four operational decisions

1. **Pairing ceremony:** one-time 128-bit short-lived pairing code with QR payload and a 256-bit shared HMAC secret; five-minute expiry and one-use completion. Native QR scanner/manual-paste UI is not wired.
2. **Cold start:** import a valid encrypted backup then probe; otherwise fresh supported login then probe; otherwise remain blocked awaiting credentials. The decision helper exists.
3. **Provider addition:** adapter onboarding checklist is exported from the runtime and requires documented official protocol, fresh probe, typed failure handling, tests and secret redaction.
4. **Kill-switch recovery:** manual owner review is required before requeue/reset; no automatic redispatch after a hard cut.

## Risk refinements and explicit exclusions

- Executor-first architecture is represented as a signed off-device executor boundary; phone WebView is not used for scheduled provider execution.
- No Safari cookie sharing, browser-session extraction, user-agent spoofing, anti-bot challenge bypass, or third-party OAuth-token export is implemented.
- GPT/Gemini/Kimi use official API adapters in this standalone phase; Claude Code authentication remains inside its official CLI. Provider challenge means manual re-authentication, never evasion.
- No real account, provider endpoint, credential, automation schedule, Notion/GitHub backup destination, native device, or production environment was touched.

## Closeout acceptance

- [x] Current feature-branch CI passed full application typecheck, targeted lint, all 53 provider-brain regression tests, full repository tests (3,674 passed, 0 failed, 6 skipped) and production build in run `49531031905` at commit `7c1c477494855f03ba3d15cb7da4b73ee9b44497`.
- [ ] Build and verify iOS/Android native app targets in CI; physical-device/emulator authentication, signing and distribution remain unverified. Package the Rust desktop host binary into the desktop installer and connect the local server route. Verify Windows Credential Manager, macOS Keychain and Linux Secret Service on each OS. Implement production Argon2id and native backup/import.
- [ ] Production WebSocket server, token rotation, cloud executor container and restart-safe host lifecycle are supplied and tested during the integration phase.
- [ ] Real 5090 verifier, language parsers/linters, Argus corpus and daily/weekly operational notification channels are supplied and tested during the integration phase.
- [ ] Owner explicitly authorizes provider credentials, automation connector registration, live smoke tests, app integration and any production release.

**No merge or deployment is authorized by this implementation branch.**


## Native platform follow-up (not yet app-activated)

- iOS: Swift package source and WKWebView bridge added under `native/ios/ProviderBrainVault`; requires an iOS app target to install the message handler and physical-device validation.
- Android: Android Keystore library and origin-restricted JavaScript bridge added under `native/android/ProviderBrainVault`; requires an Android app target to install the bridge and device/emulator validation.
- Desktop: Windows Credential Manager/DPAPI, macOS host integration, and Linux Secret Service remain open. The macOS Swift package build is not a desktop app integration.
- Browser/PWA: no hardware-backed OS keychain claim; no insecure localStorage fallback is permitted.
- Backup: real Argon2id and native import/export integration remain open.


## Native host implementation status

- iOS: SwiftUI WebView app target installs the origin-locked WKWebView Keychain bridge. The account Connections panel can initialize/unlock an owner-scoped encrypted runtime vault.
- Android: application target installs an origin-scoped, main-frame-only AndroidX WebMessageListener backed by Android Keystore AES-GCM.
- Windows/macOS/Linux: Rust vault and CLI host use the native credential store; the Node server adapter invokes the configured executable without a command shell. Installer packaging and local API route wiring remain open.
- Physical devices/emulators, signing, release distribution, production Argon2id, and backup/import are not marked complete.
