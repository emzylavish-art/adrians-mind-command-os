# Provider Brain Runtime — implementation handoff

Status: **standalone runtime implemented on a feature branch; app integration intentionally not performed**.

This is the executable core corresponding to the Adrian's MindOS Provider Brain Blueprint. It is not a claim that GPT, Gemini, Claude Code, Kimi, Ollama, an iOS app, a cloud executor, or an automation account is connected. The runtime accepts provider adapters through a strict interface; the next integration phase can wrap the repository's existing supported API routes without replacing their credential, owner, budget, or safety checks.

## Files

- `src/lib/mind/provider-brain.ts` — provider contract, lifecycle, permissions, approvals, encrypted vault, pairing, HMAC envelopes, replay buffer, scheduler primitives, cost circuit breaker, per-provider mutex, router, retries/dead-letter queue, audit replay, kill switch, executor, multi-device conflict resolution, injection filter, notification routing, and shadow verifier.
- `src/lib/mind/provider-brain.test.ts` — standard-library dry-run tests for the runtime; discovered automatically by `scripts/run-tests.mjs` because it follows the repository's `*.test.ts` convention.

No application routes, UI, migrations, credentials, environment variables, external services, or production deployment were changed.

## Contract and runtime

`BrainModule` is provider-neutral. Every call returns exactly five fields: `capabilityMap`, `sessionState`, `costEstimate`, `failureType`, and `rawResponse`. The provider adapter exposes a fresh `probe`, `dispatch`, and `healthCheck`, with optional lifecycle hooks. `wake()` always probes again and never reuses a prior capability snapshot. An unsupported or failed probe prevents dispatch. The runtime uses API adapter interfaces and explicitly does not scrape browser sessions, copy provider cookies, spoof user agents, or attempt to bypass anti-bot challenges.

A router is created for one authenticated owner. The caller must derive `ownerId` from the server-verified session, not from a browser payload. Dispatch rejects a mismatched owner. Provider credentials remain the responsibility of the existing owner-scoped provider configuration and secret-management code. Do not share a `ProviderRouter`, its policy engine, or its approval ledger between owners.

## Implemented behavior

| Blueprint area | Implemented runtime behavior |
|---|---|
| Sections 1, 3, 5 | Five-field `BrainModule` contract; lifecycle; fresh capability probe; health classification; injectable API adapters; dry-run adapter. |
| Sections 2, 16, 24 | AES-256-GCM provider vault files; 256-bit key-provider boundary; provider/schema binding; migration refusal if no migration exists; passphrase backup/import interface with exact Argon2id parameters. |
| Sections 4, 15, 17 | Low/medium/high/unknown tiers; versioned policy; standing-rule promotion and rollback; one-use task-bound approvals; five-minute expiry defaults to deny. |
| Sections 6, 7 | Executor dispatch boundary; UUID task envelopes; HMAC-SHA256 integrity; prompt hash, provider, policy, capability snapshot and sequence binding; 60-second replay buffer; high-priority signed kill message. A live WebSocket connection remains a host adapter. |
| Sections 8, 22, 25 | Scheduler tick engine; configured IANA timezone; local wall-clock occurrence calculation; ±15% jitter; quota threshold and moving-average pre-rotation helper. |
| Sections 9, 19 | Per-call cost estimate; separate executor cost; daily timezone reset; atomic projected-cost reservations, mandatory preflight quote for paid providers, 90% paid-route stop and 100% ceiling state. |
| Sections 10, 29.5 | Diff verification interface; syntax/reference/import/lint checks through injected language tools; `pass`, `fail`, and `unverified`; real test command only when the real verifier is present; provisional changes restricted to local/staging. |
| Section 11 | Last-write-wins sync resolver with a deterministic device-id tie-break and stale-device result. The sync transport remains a host integration. |
| Sections 12, 23 | Scripted dry-run provider; prompt-injection heuristic gate. |
| Sections 13, 14 | Per-provider async mutex; queue-depth/estimated wait; dead-letter context; same-provider exponential backoff (30 seconds to five minutes); provider reassignment and manual park; bounded queue draining and explicit resolved status. |
| Section 18 | Kill switch aborts active signals, records partial-state evidence, and parks task context in the shared dead-letter queue; manual review required before reset. |
| Sections 21, 28 | Compressed audit export/import; replay by task; secret-field redaction; 30-day default retention; pinned records retained. |
| Section 26 | Notification priority mapping for normal, escalated, silent, and critical events. |
| Section 27 | Local model is supported as an adapter slot with a separate executor-cost field; actual Ollama endpoint selection is an adapter integration. |
| Section 30 | Provider-addition checklist is exported as `PROVIDER_ADDITION_CHECKLIST`; only supported, documented API protocols are eligible. |
| Four operational decisions | One-time short-lived 128-bit one-use pairing code and short-lived payload; cold-start path selection; provider onboarding checklist; kill-switch recovery requires manual owner review. |

## Safety and policy decisions

The blueprint specifies high-risk `auto-allow`. This implementation intentionally does **not** implement that rule. Sending, publishing, spending, following, changing another account, or executing code that changes external state requires a one-use owner approval. Approval is bound to the exact owner, task id, provider, action, prompt hash, risk tier, policy version, and estimated cost/currency; it expires after five minutes and cannot be replayed. Unknown-risk actions always ask. A remembered denial can deny the matching action for that session but cannot create an unknown-risk allow rule.

The inbound text filter is a defensive heuristic, not a complete prompt-injection classifier. It must be supplemented by the repository's wider security checks and provider-side/tool-specific controls before integration. API credentials and provider raw payloads are not included in test fixtures as real secrets. Audit/dead-letter persistence redacts common credential field names and truncates oversized strings; this does not make arbitrary user content safe to log.

## Host integration boundaries — not yet implemented by this branch

These are deliberately separate from this standalone runtime and must be completed/verified during the later integration phase:

1. **Native iOS Keychain/biometrics:** `NativeKeychainBridge` is a typed contract. The app must implement the Keychain item with `WhenUnlockedThisDeviceOnly` and the requested biometric/passcode access control. `BiometricFailureGuard` is policy logic, not an OS authentication implementation.
2. **Production Argon2id:** `Argon2idEngine` is injected. `createArgon2idEngine` adapts a real native/Node Argon2id implementation using 21 iterations, 64 MiB, parallelism 1 and a 32-byte key. The included test uses a deterministic fake KDF solely to test parameter forwarding and AES-GCM round-trip; it is **not** a production Argon2 implementation. Backup export/import must not be enabled until a real Argon2id provider is installed and independently verified.
3. **Provider adapters:** This branch provides the common adapter contract and dry-run adapter, not live GPT/Gemini/Claude/Kimi/Ollama credentials or account sessions. The next integration step should wrap the repository's supported API adapters and preserve their current owner-scoping, BYOK encryption, budget reservations, dispatch policy, cancellation, and receipts. Claude Code should use an explicitly supported official authentication path; do not reuse a Claude.ai session cookie or export OAuth credentials to an unrelated executor.
4. **Network transport and cloud hosting:** The HMAC wire envelope, sequencing, replay buffer and executor receiver exist. A production WebSocket client/server, heartbeat I/O, device-token rotation service, TLS endpoint, Docker/ECS image, scale-to-zero hosting and reconnect orchestration are not installed or deployed here.
5. **Durable operational stores:** The provider vault is file-backed. The schedule registry, in-memory task queue, dead-letter queue, kill-switch process state and audit log are in-memory runtime objects; audit can be compressed/exported/imported. A production host must back these with owner-scoped durable storage before restart survival or multi-instance consistency can be claimed.
6. **Static verifier:** The shadow verifier requires injected parser/linter tools for each language. The tests use a fake tool to exercise all four checks. Without a real parser configured, the verifier returns `unverified`; the shadow does not run tests, execute code, or certify runtime behavior.
7. **Prompt-injection testing:** The filter is a heuristic. The full Argus corpus, per-adapter adversarial test suite, provider-specific DOM inspection, and external threat validation are not supplied by this code.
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

- `node --experimental-strip-types --test src/lib/mind/provider-brain.test.ts` — 36/36 tests passed locally and in GitHub Actions.
- Strict TypeScript check of the standalone runtime and test file — passed locally.
- GitHub Actions run `49517448282`, on commit `d7157101a6a10a54aa772957271ab3940859b157` — passed:
  - `npm ci` — installed the lockfile dependencies; npm reported zero known vulnerabilities.
  - `npm run typecheck` — full application TypeScript check passed.
  - Targeted ESLint for the runtime and its tests — passed.
  - `npm test` — 3,663 tests discovered, 3,657 passed, 0 failed, 6 skipped.
  - `npm run build` — application build passed. No deployment was performed.
- Full-repository `npm run lint` was not run; the new runtime and its test file were linted directly. No live provider, native-device, executor, or automation integration was exercised.

## Release boundary

This work is a feature-branch implementation only. Do not merge it into `main` or deploy it as a live provider/executor system until the host integration boundaries above are complete, and run owner-scoped API, native-device, persistence/restart, transport/reconnect, real Argon2id, real parser/linter, and security tests.
