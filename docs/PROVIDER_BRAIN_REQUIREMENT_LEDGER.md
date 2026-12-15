# Provider Brain Requirement Ledger

**Branch:** `feat/provider-brain-blueprint`  
**Release boundary:** implementation branch only. No merge to main and no production deployment. No live provider credentials, cookies, accounts, OAuth sessions, or external automation schedules have been connected.

This ledger separates code that exists from code that is actually activated by a host. A class or test alone is not treated as end-to-end activation.

## Status key

- **Implemented:** source code and automated tests exist.
- **Implemented / host pending:** the reusable logic exists, but a required worker, notification channel, native package, or external endpoint is not connected.
- **Not implemented:** no working implementation is present.
- **Intentionally excluded:** unsafe or unsupported session automation is not being implemented; official provider APIs are used instead.

## 30-section requirement map

| # | Requirement | Current status | Evidence / remaining boundary |
|---:|---|---|---|
| 1 | Provider-neutral BrainModule lifecycle | **Implemented** | `ProviderBrain` implements wake, sleep, health, execute, capability snapshot and teardown contracts. |
| 2 | Encrypted provider vault, native key storage, migration and backup | **Implemented / host pending** | Node AES-GCM vault, Swift Keychain/CryptoKit, Android Keystore/AES-GCM, Rust OS-keyring vault, owner-scoped native runtime snapshots, migration, backup import/export and default Argon2id KDF. Physical-device testing, app signing, installer packaging and native backup UX remain. |
| 3 | Capability probes | **Implemented / provider-specific limits** | API adapter probes and capability snapshots exist. No live probes have been run with the user's provider accounts. Website-session/DOM capability discovery is intentionally excluded. |
| 4 | Permission policy engine | **Implemented** | Risk-tier evaluation, ask-first defaults, explicit policy-version checks, session decisions and approval fingerprint binding are implemented. |
| 5 | Provider adapters | **Implemented for official APIs only** | OpenAI-compatible, Anthropic, Gemini, Groq, OpenRouter, Kimi, Ollama and injected Claude Code CLI adapters exist. No browser-cookie/session extraction or anti-bot bypass. |
| 6 | Off-device executor | **Implemented / host pending** | Executor contracts, signed task envelopes and dispatch tracking exist. No deployed worker pool, Docker/ECS/VM executor or production remote executor host is connected. |
| 7 | Signed transport and device pairing | **Implemented / server pending** | Signed WSS client, replay protection, heartbeat, token-rotation handling and encrypted vault-delta messages exist. A production WSS server, pairing-token issuer and device registration service are not connected. |
| 8 | Scheduler | **Implemented / background host pending** | Time-zone-aware schedule state, jitter and scheduler persistence exist. No always-on worker or Automations schedule is registered to run it in the background. |
| 9 | Cost accounting | **Implemented** | Pre-dispatch reservation, daily ceiling, executor spend and circuit-breaker checks exist. Cost state and reservations are now included in runtime snapshots. Provider-specific price evidence is still required before marking an adapter paid and enabling paid dispatch. |
| 10 | Diff application and verification | **Implemented / real host pending** | Common `DiffVerifier` contract, static shadow adapter, test-runner adapter, local/staging-only targets, failure dead-lettering and pinned audit events exist. The 5090 verifier and a concrete isolated working-copy host are not connected. |
| 11 | Multi-device vault synchronization | **Implemented / server pending** | Sequence recovery, conflict handling, encrypted delta client and snapshot restore exist. No live WSS sync server, pairing service or physical second-device synchronization has been verified. |
| 12 | Dry-run harness | **Implemented** | Dry-run adapter and regression coverage exist. |
| 13 | Retry and outage handling | **Implemented** | Bounded retry, failure classification, dead-letter handling and recovery state exist. |
| 14 | Per-provider execution mutex | **Implemented** | Same-provider work is serialized; separate providers can proceed independently. |
| 15 | Approval ledger | **Implemented** | Pending approvals, expiry, fingerprints and restore behavior exist. |
| 16 | Vault migration | **Implemented** | Versioned migration and backup compatibility logic exist. Native encrypted runtime snapshots validate owner and schema before restore. |
| 17 | Permission enforcement | **Implemented** | Unknown/high-risk behavior fails closed unless explicitly authorized by the active policy. |
| 18 | Hard kill switch and recovery | **Implemented / native gesture pending** | Router kill-switch enforcement, abort signals, audit events and recovery helper exist. No iOS shake gesture, Android hardware-button action or native emergency control is wired. |
| 19 | Cost circuit breaker | **Implemented** | Daily ceiling, reservations, executor cost, 90% warning/100% halt and persisted state exist. |
| 20 | Failure classification | **Implemented for API execution** | Authentication, quota, outage, challenge and unknown failure paths are classified. DOM-break classification is not active because browser-session adapters are excluded. |
| 21 | Audit, replay and retention | **Implemented** | Compressed audit archive, replay support, retention helpers and runtime snapshot persistence exist. Browser video/DOM session snapshots are not implemented. |
| 22 | Rate-limit predictor | **Implemented** | Usage-window state and conservative rate-limit handling exist. Live provider quota headers have not been verified with user credentials. |
| 23 | Prompt-injection defense | **Implemented / independent corpus review pending** | Heuristic detection and policy enforcement exist. A separately maintained adversarial corpus and independent security review are still required. |
| 24 | Encrypted backup and external delivery | **Implemented / connector delivery pending** | Backup import/export now defaults to Argon2id (21 iterations, 65,536 KiB, parallelism 1, 32-byte key, 16-byte salt). Scheduled Notion/GitHub backup delivery is not connected. |
| 25 | Time-zone behavior | **Implemented** | Scheduler and daily cost accounting use configured time zones. |
| 26 | Notification priorities and review notifications | **Implemented / delivery and schedule pending** | Priority mapping, daily provisional digest, seven-day escalation, retry-safe idempotency and persistent review state exist. No real push/desktop/Notion delivery adapter or automatic daily tick is connected. |
| 27 | 5090 local model slot | **Implemented / hardware host pending** | Ollama adapter and local-model slot exist. No 5090 device, local model endpoint or real verifier has been connected or tested. |
| 28 | Retention and cleanup | **Implemented** | Audit and runtime retention helpers exist. Host scheduling of cleanup remains part of background-worker integration. |
| 29 | Fallback chain | **Implemented** | Ordered fallback routing, policy gates, health state and retry boundaries exist. Live fallback behavior has not been exercised with real provider accounts. |
| 30 | Reference repository review | **Implemented as design review** | The relevant reference patterns are documented in the handoff. No third-party repository was copied wholesale or granted runtime access. |

## Section 29.5 — Provisional / shadow verification

**Code logic: implemented. Operational activation: host pending.**

- Three outcomes are represented: `green-verified`, `provisional-complete`, and `unverified-complete`.
- The shadow and real verifier share the same `DiffVerifier` interface.
- During the transition period, both verifiers run against the same working copy in parallel.
- Any status disagreement is recorded as a pinned `shadow-miss` audit event.
- The transition tracker persists sample count, agreement count and disagreement evidence.
- Demotion to shadow prefilter is gated on at least seven elapsed days and strictly greater than 95% agreement.
- A failed real verifier discards the working copy and sends the diff plus diagnostics to the dead-letter queue.
- Provisional/unverified changes remain limited to local/staging. Production promotion requires a passing real-verifier record.
- Daily digest and seven-day escalation logic are implemented, retry-safe, and included in runtime snapshots.

**Still required:** connect the real 5090 verifier, an isolated working-copy adapter, an automatic daily scheduler tick, and a real notification delivery channel. Until then, the code must not claim that a daily notification was delivered or that the real-verifier transition is complete.

## Four operational decisions

| Decision | Current status | Remaining |
|---|---|---|
| Pairing ceremony: one-use code, QR payload, HMAC token, expiry | **Implemented / UI pending** | Pairing service, QR scanner and device-registration UI are not connected. |
| Cold-start sequence | **Implemented as decision helper** | Native app startup does not yet automatically run restore, probe, reconcile and resume. |
| Provider addition checklist | **Implemented as checklist logic** | Not yet wired into the provider connection wizard. |
| Kill-switch recovery sequence | **Implemented as recovery helper** | Native gesture/button activation and recovery UI are not connected. |

## Three risk refinements

1. **Executor-first architecture:** scheduled provider execution belongs on an authorized executor host, not in an iPhone WebView. The mobile app is a control surface and native vault host only.
2. **Provider-session restrictions:** no third-party browser-cookie/session extraction, OAuth-session reuse, user-agent spoofing or anti-bot bypass. Only official provider APIs and user-authorized CLI adapters are supported.
3. **Fail-closed activation:** no provider credentials, accounts, live schedules, Notion/GitHub delivery or production endpoints were activated. Missing native storage, keys, verifier hosts or delivery channels must report unavailable rather than fall back to browser storage or claim success.

## Cross-platform activation matrix

| Platform | Code in branch | Automated build target | Still unverified |
|---|---|---|---|
| iPhone / iPad | SwiftUI app shell, Keychain/CryptoKit vault, Face ID/device-owner auth, origin-locked WKWebView bridge, runtime snapshot store | XcodeGen + iOS Simulator build | Physical iPhone/iPad auth, signing, distribution and real app-to-runtime lifecycle |
| Android | App shell, Android Keystore AES-GCM, biometric/device-credential prompt, origin-scoped main-frame WebMessageListener | Gradle app assemble | Physical Android auth, device/OS variants, signing and distribution |
| Windows | Rust vault using Windows native credential store, CLI host, local API adapter | Windows Rust CI matrix | Real Credential Manager session and packaged desktop installer |
| macOS | Rust vault using Keychain, CLI host, local API adapter | macOS Rust CI matrix | Real Keychain user session and packaged desktop installer |
| Linux | Rust vault using Secret Service, CLI host, local API adapter | Linux Rust CI matrix | Real desktop Secret Service session; headless sessions without a keyring fail closed |
| Ordinary browser / PWA | No native OS key store | Web application build | Native vault is deliberately unavailable; no localStorage fallback |

## Verification and release boundary

- All source changes remain on `feat/provider-brain-blueprint`.
- No merge, pull request merge, alias promotion or production deployment is authorized.
- No real provider credentials or account sessions have been supplied or connected.
- The new cross-platform CI jobs must finish successfully before the latest source state can be marked tested.
- Physical-device tests, app signing, desktop installer packaging, real 5090 verification, background scheduling, notification delivery and external backup delivery remain explicit open gates.
