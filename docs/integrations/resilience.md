# Integration resilience: backoff, circuit breaker and retry guidance

[`src/lib/mind/integration-resilience.ts`](../../src/lib/mind/integration-resilience.ts) provides pure, secret-free primitives that sit on top of the existing provider lifecycle (`provider-lifecycle.ts`), rate limiters (`limits.ts` / `rate-limit.server.ts`) and failure envelope (`failure-envelope.ts`). They decide **whether** a call may be attempted now, **how long** an explicit retry should wait, and when a repeatedly failing destination should be paused.

They do not execute retries. Every external action still requires an explicit owner action or approved dispatch, and a paused circuit only delays a later explicit attempt — it never schedules one.

## Primitives

| Helper | Behaviour |
|---|---|
| `adaptiveBackoffMs({ attempt, baseMs?, maxMs?, jitterRatio?, rng? })` | Exponential delay for a 1-based attempt with bounded symmetric jitter (default ±20%). Consecutive attempt ranges do not overlap. |
| `retryAfterDelayMs(header, { now?, maxMs? })` | Parses delta-seconds (including decimals) or HTTP-dates into a bounded delay; returns `null` for unusable values so callers fall back to their own backoff instead of treating garbage as "retry now". |
| `retryDelayMs({ attempt, retryAfterHeader, ... })` | The longer of the server's Retry-After and the local backoff. |
| `circuitDecision(snapshot, key, options)` | Admits a call when closed, blocks while open, and admits exactly one half-open trial after the cooldown elapses. |
| `CircuitRegistry` (`admit` / `success` / `failure` / `snapshot` / `describe` / `reset`) | Process-local registry keyed by destination. Opens after a consecutive-failure threshold (default 3), doubles the cooldown on repeated failed trials up to a cap (default 30 s → 10 min), honours a longer Retry-After, and never trips on non-retryable 4xx. |
| `sharedIntegrationCircuits` | Shared registry for public catalogue discovery keys (`pipedream-components`, `apis-guru`, `npm-registry-search`). |
| `sharedProviderCircuits` | Separate shared registry for model-provider dispatches. Keeping it separate means a catalogue outage never pauses the owner's chosen model, and vice versa. |

## Where it is wired

- **Public catalogue discovery** (`connector-catalog.server.ts`): the three discovery adapters admit through a circuit; when open they serve the cached/bundled fallback and append a "paused after repeated upstream failures. Next attempt after …" warning. Tests inject `circuits`.
- **Model provider calls** (`provider-call.ts`): `callConfiguredProvider` and `routeSelectedModel` accept optional `circuits` / `circuitKey` / `backoffBaseMs` / `backoffMaxMs` / `now` / `rng`. An open circuit returns `{ dispatched: false, circuitOpen: true }` without contacting the provider; 429 responses include a bounded `retryAfterMs` guidance value in addition to the existing `retryAfter` string. When no circuit registry is passed, behaviour is identical to before.
- **Owner-saved custom providers** (`ai-provider-config.server.ts` `executeCustomChat`): same optional circuit gate, keyed `owner:<id>:custom:<providerId>` by the caller or `custom:<providerId>` by default; the breaker records retryable statuses and transport failures and closes on the next recorded success.
- **Dispatch call sites** (`turn.server.ts`, `fleet-connected-adapters.server.ts`): pass `sharedProviderCircuits` with an owner-namespaced key (`owner:<id>:<provider>`), so one owner's upstream failures never pause another owner's model.
- **Environment model-catalogue discovery** (`environment-model-catalog.server.ts` `refreshEnvironmentModelCatalog`): optional circuit keyed `owner:<id>:discovery:<provider>` (the providers route passes it). An open circuit answers the explicit refresh request with `ok:false` and a "paused after repeated upstream failures" error plus the retry time, and never contacts the provider.
- **Owner MCP custom connections** (`custom-connection.ts` `refreshMcp`): optional circuit keyed `owner:<id>:mcp:<connectionId>` (the refresh server function and the production tool-list path pass it). Transport/server failures count toward the breaker; a schema mismatch or auth refusal does not; a successful handshake + tool listing closes it.
- **Owner custom-connection calls** (`custom-connection.ts` `callCustomConnection`): the same `owner:<id>:mcp:<connectionId>` breaker as discovery, passed explicitly by `custom-connection-fns.ts`. Transport/server failures count, auth refusals (`unauthorized`) and schema problems (`incompatible`) do not, and a successful GET/POST/MCP call closes the circuit. While open the call is refused before any contact with "This server is paused after repeated upstream failures. Nothing was called." Injected transports stay exempt.
- **MCP tool calls** (`mcp/registry.ts` `callRegistryTool`): the same owner-scoped `owner:<id>:mcp:<serverId>` key. Production (no injected fetch) tool calls admit through `sharedIntegrationCircuits`; transport/server failures on initialize or `tools/call` count, an auth refusal (`unauthorized`) does not, and a successful call closes the circuit. While open, the call returns `code: "circuit_open"` with "This server is paused after repeated upstream failures. Nothing was called." without contacting the server. Discovery and tool calls therefore share one breaker per connection.
- **xAI 429 backoff** (`xai-adapter.ts` `xaiRateLimitBackoffMs`): a usable Retry-After header still wins; without one the wait is jittered exponential from the existing 250 ms default, bounded by the existing 2 s cap, with non-overlapping attempt ranges.
- **OAuth authorization renewal** (`connectors/token-refresh.ts` `resolveOAuthAccessToken`): production renewals without an injected fetch share `sharedIntegrationCircuits` keyed `owner:<id>:oauth:<connector>`. A network error, 429 or 5xx on the token endpoint is transient: it counts toward the breaker, returns `reconnect:false` with "The saved connection is unchanged", and never persists `reconnect_required`. A definitive grant rejection (invalid_grant/4xx) still records `reconnect_required` and closes the circuit. While the circuit is open, renewal is not attempted.
- **Cloud media storage tokens** (`media/storage/credentials.ts` `resolveStorageToken`): an encrypted OAuth Google Drive grant is resolved through the circuit-gated `resolveOAuthAccessToken`, so a paused renewal surfaces the stored-connection-unchanged message and never leaks plaintext into logs or the audit file.
- **Managed browser worker** (`managed-browser.server.ts` `managedBrowserRequest`): the env-configured worker shares `sharedIntegrationCircuits` keyed `owner:<id>:browser:worker`. A worker timeout, network error or unconfirmed reply counts toward the breaker and leaves the session `uncertain`; a confirmed reply closes it. While open, new actions return HTTP 503 with "The browser worker is paused after repeated upstream failures. Nothing was sent." without contacting the worker. `stop` and `recover` are exempt so an owner can always reconcile or close a stuck session. A caller-injected worker stays exempt unless a registry is passed. The owner diagnostics read the same key as `circuit_open` on the `browser:managed` capability.
- **Voice reconnect backoff** (`voice-live/spam-guard.ts`): jittered via `adaptiveBackoffMs` in non-overlapping 400/800/1600 ms ranges.

Circuits are never shared across owners: the production keys above are prefixed `owner:<id>:`. The provider diagnostics report includes the owner's circuit state (`circuit_open` blocker reason with an "elapsed cooldown lets it through" rule). The same report also reads `owner:<id>:oauth:<connector>` and `owner:<id>:mcp:<serverId>` from `sharedIntegrationCircuits`, so an open OAuth-renewal or MCP breaker shows up as `circuit_open` on the matching capability row.

## Diagnostics

`integrationDiagnostics` (`src/lib/mind/integration-diagnostics-fns.ts`) is an owner-authenticated, read-only `GET` server function that returns the self-diagnostic report plus any provider circuit currently pausing that owner (`providerCircuits`). It triggers no inference, discovery, refresh or writes. `GET /api/mind/mcp/servers?view=health` includes a compact `diagnostics` summary (`summary`, `blockers`, `anyOperational`) for the same reason.

## Honesty boundary

- A circuit is transient process-local state. It is never persisted, never treated as a credential, and a cold start begins closed.
- Every retry hint is guidance. No automatic retry is started by this module, and no paid or consequential operation is ever retried automatically.
- A rate limit or transport failure is reported as a restriction or activation; it is never rewritten into success.
