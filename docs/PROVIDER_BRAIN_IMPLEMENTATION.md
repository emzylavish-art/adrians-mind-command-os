# Adrian's Mind OS — Provider Brain implementation handoff

**Branch:** `feat/provider-brain-blueprint`  
**Release boundary:** branch-only implementation. No merge to main and no production deployment. No live provider credentials, browser sessions, OAuth sessions or external automation schedules were connected.

## What is implemented

### Provider Brain runtime
- Provider-neutral `BrainModule` lifecycle and capability snapshots.
- Official API adapters for OpenAI-compatible, Anthropic, Gemini, Groq, OpenRouter, Kimi and Ollama endpoints, plus an injected Claude Code CLI runner.
- Risk-tier permission policy, approval fingerprints, per-provider mutex, retry/failure classification, fallback routing and kill-switch enforcement.
- Daily cost ceiling with reservations, executor spend and persisted circuit state.
- Scheduler state, queue/dead-letter recovery, idempotency cache and compressed audit replay.

### Runtime persistence and native vault
- `ProviderBrainRuntimePersistenceCoordinator` saves/restores scheduler, queue, dead letters, approvals, audit, kill switch, provisional reviews, verifier-transition state, cost reservations/spend, executor sequence and idempotency results as one owner-bound snapshot.
- `NativeProviderRuntimeStore` stores complete snapshots through the native bridge. It requires load-before-save and preserves corrupt, locked or unknown-format data instead of replacing it.
- `EncryptedProviderRuntimeStore` provides the owner-scoped server/desktop AES-256-GCM store.
- Backup export/import now uses the production Argon2id engine by default: 21 iterations, 65,536 KiB memory, parallelism 1, 32-byte key and 16-byte salt.
- Native vault keys are not exported to JavaScript.

### Native platform hosts
- **iOS:** SwiftUI WebView app target; Keychain-backed AES-GCM key material, CryptoKit, Face ID/device-owner authorization, origin-locked WKWebView message bridge and bounded encrypted payloads.
- **Android:** WebView app target; Android Keystore AES-GCM, biometric/device-credential authorization, origin-scoped main-frame WebMessageListener and lifecycle cleanup.
- **Desktop:** Rust host using Windows Credential Manager, macOS Keychain and Linux Secret Service; Node server adapter and owner-authenticated local API route.
- **Ordinary browser/PWA:** native vault stays unavailable; no localStorage fallback.

### Section 29.5 verification
- Static shadow and real verifier use the same `DiffVerifier` contract.
- During transition, both verifiers run in parallel against the same working copy.
- Disagreements become pinned `shadow-miss` audit records.
- The transition state persists and only demotes shadow to prefilter after seven days and strictly more than 95% agreement.
- Real-verifier failures discard the working copy and attach the diff/diagnostics to the dead-letter queue.
- `green-verified`, `provisional-complete` and `unverified-complete` are recorded. Provisional/unverified work is local/staging only.
- Daily digest and seven-day escalation logic is implemented with idempotent delivery keys, retry behavior and persistent delivery markers.

## What is not activated yet

These are real integration gates, not completed items:

1. **Provider accounts:** no live API keys or provider accounts have been connected. The user will add these.
2. **5090 verifier:** no physical 5090 host or real verifier endpoint is connected. The common interface and transition logic are ready for that host.
3. **Background execution:** the scheduler and notification tick exist, but no always-on worker or scheduled automation calls them in the background.
4. **Notification delivery:** daily digest/escalation delivery is an injected host interface. No push, desktop, Notion or other delivery channel is connected.
5. **Transport server:** signed WSS client exists; production WSS server, pairing issuer and multi-device sync endpoint are not connected.
6. **Pairing and recovery UI:** QR payload/HMAC pairing logic, cold-start decision helper, provider-add checklist and kill-switch recovery helper exist; QR scanning, native startup orchestration and emergency gesture/button UI remain.
7. **Real workspace host:** diff verification interfaces and test-runner adapter exist; an isolated working-copy host and the 5090 executor are not connected.
8. **Backup delivery:** encrypted backup import/export is implemented; scheduled Notion/GitHub backup delivery is not connected.
9. **Native verification:** CI simulator/emulator builds are not a substitute for physical iPhone/Android biometric and keychain/keystore tests.
10. **Packaging:** native app signing/distribution and bundling the desktop host binary into the existing installers remain.
11. **Provider-specific cost evidence:** paid dispatch must not be enabled without a verified cost estimate for the selected model.

## CI and artifacts

The workflow `.github/workflows/provider-brain-tests.yml` covers:
- Full application typecheck, targeted lint, Provider Brain regression suites, full repository tests and production build (build only; no deployment).
- iOS Swift package and iOS Simulator app build.
- Android application/debug APK build.
- Rust desktop vault test/build matrix on Windows, macOS and Linux.
- Native artifacts are uploaded by CI when their platform jobs pass.

**Do not mark the latest code tested until the latest workflow run is green.** Earlier successful verification runs apply only to the source commit they tested; they do not certify subsequent changes.

## Security and release boundaries

- No third-party WebView cookie/session extraction, OAuth-session reuse, user-agent spoofing or anti-bot bypass is implemented.
- iPhone/Android are control and native-vault hosts, not scheduled provider-execution hosts.
- Native storage and desktop keyring failures are fail-closed; no browser storage fallback.
- No main merge, PR merge, production deployment, domain promotion or production configuration change has been performed.
