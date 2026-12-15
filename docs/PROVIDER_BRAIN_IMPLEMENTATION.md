# Provider Brain Runtime — implementation handoff

Status: **standalone Provider Brain runtime, official API adapters, encrypted runtime persistence, and signed WebSocket transport implemented on a feature branch; app integration and live credentials intentionally not connected**.

This is the executable core corresponding to the Adrian's MindOS Provider Brain Blueprint. It is not a claim that GPT, Gemini, Claude Code, Kimi, Ollama, an iOS app, a cloud executor, or an automation account is connected. The runtime accepts provider adapters through a strict interface; the next integration phase can wrap the repository's existing supported API routes without replacing their credential, owner, budget, or safety checks.

## Files

- `docs/PROVIDER_BRAIN_REQUIREMENT_LEDGER.md` — section-by-section status for all 30 sections, Section 29.5, four operational decisions, risk refinements, and integration-only acceptance gates.
- `src/lib/mind/provider-brain.ts` — provider contract, lifecycle, permissions, approvals, encrypted vault, pairing, HMAC envelopes, replay buffer, scheduler primitives, cost circuit breaker, per-provider mutex, router, retries/dead-letter queue, audit replay, kill switch, executor idempotency and vault-delta handling, multi-device conflict resolution, injection filter, notification routing, shadow verifier, provisional-review ledger, and per-owner runtime composition root.
- `src/lib/mind/provider-brain.test.ts` — runtime contract and regression tests.
- `src/lib/mind/provider-brain-adapters.ts` — official API adapters for OpenAI, Gemini, Anthropic API, Groq, OpenRouter, Kimi, Ollama, and an injected official Claude Code CLI runner.
- `src/lib/mind/provider-brain-adapters.test.ts` — provider protocol, credential-gating, tool-call, and CLI fixture tests.
- `src/lib/mind/provider-brain-persistence.ts` — owner-scoped AES-256-GCM encrypted runtime snapshot store and capture/restore coordinator.
- `src/lib/mind/provider-brain-persistence.test.ts` — encrypted persistence, cross-owner, tamper, and restart-recovery tests.
- `src/lib/mind/provider-brain-transport.ts` — WSS-first transport client with rotating device-token handshake, 15-second heartbeat, HMAC envelopes, kill priority, encrypted vault-delta messages, and 60-second replay.
- `src/lib/mind/provider-brain-transport.test.ts` — fake-socket transport, signing, token rotation, and replay tests.

No application routes, UI, migrations, credentials, environment variables, external services, or production deployment were changed.

## Contract and runtime

`BrainModule` is provider-neutral. Every call returns exactly five fields: `capabilityMap`, `sessionState`, `costEstimate`, `failureType`, and `rawResponse`. The provider adapter exposes a fresh `probe`, `dispatch`, and `healthCheck`, with optional lifecycle hooks. `wake()` always probes again and never reuses a prior capability snapshot. An unsupported or failed probe prevents dispatch. The runtime uses API adapter interfaces and explicitly does not scrape browser sessions, copy provider cookies, spoof user agents, or attempt to bypass anti-bot challenges.

A router is created for one authenticated owner. The caller must derive `ownerId` from the server-verified session, not from a browser payload. Dispatch rejects a mismatched owner. Provider credentials remain the responsibility of the existing owner-scoped provider configuration and secret-management code. Do not share a `ProviderRouter`, its policy engine, or its approval ledger between owners.

## Implemented behavior

| Blueprint area | Implemented runtime behavior |
|---|---|
| Sections 1, 3, 5 | Five-field `BrainModule` contract; lifecycle; fresh capability probe; health classification; official API adapters for OpenAI, Gemini, Anthropic API, Groq, OpenRouter, Kimi, and Ollama; injected Claude Code CLI runner; dry-run adapter; OpenAI-compatible, Gemini, and Anthropic tool-call request shapes. |
| Sections 2, 16, 24 | AES-256-GCM provider vault files; 256-bit key-provider boundary; provider/schema binding; migration refusal if no migration exists; passphrase backup/import interface with exact Argon2id parameters. |
| Sections 4, 15, 17 | Low/medium/high/unknown tiers; versioned policy; standing-rule promotion and rollback; one-use task-bound approvals; five-minute expiry defaults to deny. |
| Sections 6, 7 | Executor dispatch boundary; UUID task envelopes; HMAC-SHA256 integrity; SHA-256 prompt hash, provider, policy, capability snapshot and sequence binding; 60-second replay buffer; WSS-first client transport; rotating device-token handshake; 15-second heartbeat; signed kill priority; encrypted vault-delta envelope. A production WebSocket server and container deployment remain host integration. |
| Sections 8, 22, 25 | Scheduler tick engine; configured IANA timezone; local wall-clock occurrence calculation; ±15% jitter; quota threshold and moving-average pre-rotation helper. |
| Sections 9, 19 | Per-call cost estimate; separate executor cost; daily timezone reset; atomic projected-cost reservations, mandatory preflight quote for paid providers, 90% paid-route stop and 100% ceiling state. |
| Sections 10, 29.5 | Diff verification interface; syntax/reference/import/lint checks through injected language tools; `pass`, `fail`, and `unverified`; real test command only when the real verifier is present; provisional changes restricted to local/staging; daily digest, review ledger, and seven-day blocking escalation for unreviewed provisional work. |
| Section 11 | Last-write-wins sync resolver with deterministic device-id tie-break and stale-device result; encrypted owner-scoped runtime snapshots can persist and restore schedules, queued tasks, dead letters, approvals, audit archive, kill-switch state, transport sequence, and idempotency keys. A live multi-device sync endpoint remains host integration. |
| Sections 12, 23 | Scripted dry-run provider; prompt-injection heuristic gate. |
| Sections 13, 14 | Per-provider async mutex; queue-depth/estimated wait; dead-letter context; same-provider exponential backoff (30 seconds to five minutes); provider reassignment and manual park; bounded queue draining and explicit resolved status; executor idempotency result cache with 24-hour TTL and encrypted snapshot export/restore. |
| Section 18 | Kill switch aborts active signals, records partial-state evidence, and parks task context in the shared dead-letter queue; manual review required before reset. |
| Sections 21, 28 | Compressed audit export/import; replay by task; secret-field redaction; 30-day default retention; pinned records retained. |
| Section 26 | Notification priority mapping for normal, escalated, silent, and critical events. |
| Section 27 | Local model is supported as an adapter slot with a separate executor-cost field; actual Ollama endpoint selection is an adapter integration. |
| Section 30 | Provider-addition checklist is exported as `PROVIDER_ADDITION_CHECKLIST`; only supported, documented API protocols are eligible. |
| Four operational decisions | One-time short-lived 128-bit one-use pairing code and short-lived payload; cold-start path selection; provider onboarding checklist; kill-switch recovery requires manual owner review. |

## Safety and policy decisions

The policy now matches the blueprint: high-risk `auto-allow` is supported only when explicitly configured by the owner in the provider's versioned policy; the default remains `ask-first`. Session overrides are scoped to one session, standing rules require explicit promotion and can be rolled back, and unknown-risk actions always ask. One-use approvals remain bound to the exact owner, task id, provider, action, prompt hash, risk tier, policy version, and estimated cost/currency; they expire after five minutes and cannot be replayed.

The inbound text filter is a defensive heuristic, not a complete prompt-injection classifier. It must be supplemented by the repository's wider security checks and provider-side/tool-specific controls before integration. API credentials and provider raw payloads are not included in test fixtures as real secrets. Audit/dead-letter persistence redacts common credential field names and truncates oversized strings; this does not make arbitrary user content safe to log.

## Host integration boundaries — not yet implemented by this branch

These are deliberately separate from this standalone runtime and must be completed/verified during the later integration phase:

1. **Native iOS Keychain/biometrics:** `NativeKeychainBridge` is a typed contract. The app must implement the Keychain item with `WhenUnlockedThisDeviceOnly` and the requested biometric/passcode access control. `BiometricFailureGuard` is policy logic, not an OS authentication implementation.
2. **Production Argon2id:** `Argon2idEngine` is injected. `createArgon2idEngine` adapts a real native/Node Argon2id implementation using 21 iterations, 64 MiB, parallelism 1 and a 32-byte key. The included test uses a deterministic fake KDF solely to test parameter forwarding and AES-GCM round-trip; it is **not** a production Argon2 implementation. Backup export/import must not be enabled until a real Argon2id provider is installed and independently verified.
3. **Provider credentials and live execution:** Official API adapter implementations now exist for OpenAI, Gemini, Anthropic API, Groq, OpenRouter, Kimi, and Ollama. A Claude Code CLI adapter exists behind an injected runner; authentication stays inside the official CLI and no OAuth token is exported. No credentials are configured and no real provider request was made. The adapters must be connected to the repository's owner-scoped secret store and existing budget/receipt layer only during the later integration phase.
4. **Network transport and cloud hosting:** The HMAC wire envelope, sequencing, replay buffer, WSS-first transport client, 15-second heartbeat, rotating-token handshake, kill priority and encrypted vault-delta envelopes exist with fake-socket tests. A production WebSocket server, real token-rotation service, TLS endpoint, Docker/ECS image, scale-to-zero hosting and deployment are not installed or deployed here.
5. **Durable operational stores:** Provider vault files and owner-scoped encrypted runtime snapshots are implemented. The runtime snapshot coordinator exports/restores scheduler entries, queued tasks, dead letters, pending approvals, compressed audit history, kill-switch state, transport sequence and idempotency keys. The host must supply a device-bound key provider and call the snapshot coordinator at lifecycle boundaries; multi-process locking and database-backed distributed consistency are not claimed.
6. **Static verifier:** The shadow verifier requires injected parser/linter tools for each language. The tests use a fake tool to exercise all four checks. Without a real parser configured, the verifier returns `unverified`; the shadow does not run tests, execute code, or certify runtime behavior. The 5090 dual-verifier rollout and seven-day agreement measurement remain blocked on that hardware.
7. **Prompt-injection testing:** The inbound filter is a heuristic and the provider adapters do not execute returned tool calls; tool dispatch must pass through the permission/router layer. The full Argus corpus, per-adapter adversarial test suite, provider-specific DOM inspection, and external threat validation are not supplied by this code.
8. **User-facing surfaces and operations:** No dashboard, native notifications, shake/hardware kill gesture, device QR scanner, approval screen, provider-add wizard, automation connector registration, scheduled background worker, Notion/GitHub backup delivery, or live smoke probes were wired. No live account, remote endpoint, or scheduled task was touched.

The mobile WebView cookie sharing, third-party session capture and anti-detection suggestions in the source blueprint are intentionally excluded. Official API adapters and manual re-authentication are the supported path. An authentication challenge is surfaced as `auth-expired`; the runtime does not attempt to defeat it.

## Usage shape for the integration phase

```ts
const brain = new ProviderBrain("openai", supportedApiAdapter, "USD");
await brain.wake(); // performs a fresh capability probe

const router = new ProviderRouter({
  ownerId: authenticatedUser.id, // server-verified session identity
  brains: [brain],
  fallbacks: { read: ["openai"] },
  costCircuitBreaker: new CostCircuitBreaker({ currency: "USD", dailyCeiling: 10 }),
  paidProviders: ["openai"],
});

const task = {
  ownerId: authenticatedUser.id,
  id: crypto.randomUUID(),
  providerId: "openai",
  taskType: "read",
  prompt: "Summarize the approved source",
  riskTier: "low",
  sessionId: serverSession.id,
  policyVersion: 1,
};
const result = await router.dispatch(task);
```

For an approval-required action, `dispatch` returns an `approvalId` and expiry. The authenticated owner approval handler calls `router.resolveApproval(approvalId, "approve")`; the server then retries the exact same task once with `{ approvalId }`. Never accept a client-supplied `approved` boolean.

## Verification run for this change

- Provider-brain runtime, API adapter, encrypted persistence, and transport regression suites — **53/53 passed** in GitHub Actions.
- GitHub Actions run `49531031905`, commit `7c1c477494855f03ba3d15cb7da4b73ee9b44497` — **success**:
  - `npm ci` — passed; npm reported zero known vulnerabilities.
  - `npm run typecheck` — full application typecheck passed.
  - Targeted ESLint for all eight Provider Brain runtime/adapter/persistence/transport source and test files — passed.
  - `npm test` — **3,680 tests discovered, 3,674 passed, 0 failed, 6 skipped**.
  - `npm run build` — passed; no deployment performed.
- Full-repository `npm run lint` is not part of this branch workflow. No live provider, native-device, production WebSocket server, or automation integration was exercised.
- Final verified branch head at the time of this run: `feat/provider-brain-blueprint@7c1c477494855f03ba3d15cb7da4b73ee9b44497`.

## Release boundary

This work is a feature-branch implementation only. Do not merge it into `main` or deploy it as a live provider/executor system until the host integration boundaries above are complete, and run owner-scoped API, native-device, persistence/restart, transport/reconnect, real Argon2id, real parser/linter, and security tests.


## Native vault implementation follow-up

The branch now contains native vault host modules in addition to the standalone runtime:

- `native/ios/ProviderBrainVault` is a Swift Package using CryptoKit AES-GCM, a device-only Keychain item, LocalAuthentication, file protection, provider-bound authenticated data, a WKWebView reply bridge, and an HTTPS main-frame host allowlist. The 256-bit key stays in Keychain; JavaScript sends/receives vault payloads but never receives the key.
- The iOS lockout guard records three consecutive biometric failures and blocks access for thirty minutes. After the cooldown, the module requests system device-owner authentication. Apple exposes device-owner authentication with system passcode fallback; the exact prompt behavior remains OS-controlled and must be verified on a physical iPhone.
- `native/android/ProviderBrainVault` is an Android library using Android Keystore AES-256-GCM keys, strong biometric/device-credential authentication, invalidation on biometric enrollment changes, encrypted app-private vault files, a thirty-minute failure cooldown, and an HTTPS-host-restricted WebView JavaScript bridge.
- `src/lib/mind/provider-brain-native-vault.ts` provides fail-closed iOS, Android, and desktop API bridge clients with tests. It deliberately does not fall back to localStorage or expose raw native key bytes.
- The account Connections panel exposes an explicit initialization/unlock action. It hashes the authenticated owner ID to a local provider namespace, initializes only when the vault file is missing, and refuses to overwrite corrupt, locked, or unknown-format existing data.
- `src/lib/mind/provider-brain-argon2id.ts` now supplies the production backup KDF by default using `@noble/hashes` 2.4.0 Argon2id with 21 iterations, 65,536 KiB memory, parallelism 1, and a 32-byte key. The backup salt remains 16 random bytes. The engine rejects altered parameters and short passphrases.
- The desktop local API route is owner-authenticated, same-origin protected, rate-limited, and calls the configured Rust host without a shell. The desktop settings panel only advertises the native host when the configured executable exists.
- CI now has Node runtime/typecheck/build, macOS Swift package and iOS Simulator app build, Android app/library build, and Windows/macOS/Linux Rust keyring build/test jobs.

**Mobile host activation:** an XcodeGen iOS app target now embeds the Swift package, loads the Adrian's Mind OS HTTPS origin, installs the Keychain bridge before navigation, and restricts bridge calls to that HTTPS main-frame host. An Android application target now embeds the Keystore library, loads the same HTTPS origin, and installs an AndroidX WebMessageListener restricted to that origin and main frame. The account Connections settings now expose an explicit “Initialize / unlock” action; it creates an owner-scoped runtime vault only when no prior vault exists and preserves existing or unreadable data. No provider API key is added, uploaded, or tested by this action.

**Desktop host implementation:** a Rust native vault library and stdin/stdout host executable now use Windows Credential Manager, macOS Keychain, and Linux Secret Service through the platform keyring crate. A server-only Node adapter invokes the packaged binary without a shell. The executable must be packaged and configured with `ADRIAN_MINDOS_VAULT_HOST` by the desktop host; the existing website itself does not bundle or invoke this executable yet.

**Remaining activation/verification gates:** no physical iPhone or Android device/emulator run has been completed; native app signing/distribution and store submission are not done; the desktop binary is not yet packaged into the existing desktop installer. The desktop local API route is wired but requires the packaged executable path in `ADRIAN_MINDOS_VAULT_HOST`. Native backup/import UI and end-to-end ProviderBrainRuntime snapshot restore through each host remain open. The Swift macOS package build is compile/test coverage, not proof of iOS Keychain behavior on macOS. Browser/PWA mode intentionally remains unable to claim hardware-backed OS key storage.

The previous JavaScript-returned `NativeKeychainBridge` key contract has been removed. Native host bridges now perform vault encryption/decryption inside the platform host so raw key material does not cross the WebView boundary.
