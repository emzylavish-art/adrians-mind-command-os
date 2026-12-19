# Integration health register

The living register for every integration surface in Adrian's Mind OS. It answers one question honestly: **what evidence actually exists for each integration right now?**

Source of truth (live): [`src/lib/mind/integration-health-register.ts`](../../src/lib/mind/integration-health-register.ts)
Tests: [`src/lib/mind/integration-health-register.test.ts`](../../src/lib/mind/integration-health-register.test.ts)

## Five sequential states

| State | What it proves | What it does NOT prove |
|---|---|---|
| **implemented** | An adapter, route or MCP/client module exists in this repository at the listed paths. | That any account, key or endpoint exists. |
| **configured** | Required server-side settings or a saved owner credential are present. | That the provider accepts the credential. |
| **authenticated** | The provider accepted the credential at a recorded check (e.g. a verified identity or successful refresh), and no expiry/reconnect/revocation problem is recorded. | That a real operation ran. |
| **tested** | An explicit test or bounded probe succeeded. | Continuous availability or permission for other resources. |
| **operational** | A bounded real operation succeeded within the freshness window **and** authentication evidence still stands. | That unrelated operations on the same provider will succeed. |

Rules enforced in code:

- A level is only "proven" when its own evidence is present. Missing evidence is **unknown**, never assumed. Explicit negative evidence is **unproven**.
- Higher levels are never inferred from lower ones. A saved authorization is not a successful operation. An implemented adapter is not a working connection.
- A positive claim above an unproven or unknown lower level is downgraded to "unknown". Nothing skips a gap.
- **operational** requires a `lastSuccessAt` timestamp inside the freshness window (default 24 h, never in the future). A stale success is reported as stale and does not count as operational today.
- Notes are sanitized: control characters are replaced, authorization headers/cookies/Bearer tokens/`key=value` credentials and long high-entropy runs are redacted, and length is bounded. Register rows never carry tokens, ciphertexts, headers or environment values.

## How to read a row

Each row reports `reached` (highest sequentially proven state), `blockedAt` (first state that is not proven), a fixed summary and the next unproven state. Shared helper functions:

- `integrationCatalogue()` — the fixed list of implemented integration surfaces with repo-relative evidence paths and optional docs.
- `integrationHealthRow(entry, evidence, options)` — compute one row.
- `buildIntegrationHealthRegister({ evidence, now, freshnessWindowMs })` — compute the whole register and counts; unknown ids are ignored.
- `integrationAtLeast(row, level)` — true only when the row's proven state is at least `level`.
- `evidenceFromGrantStatus(status, extra)` — map an existing OAuth status payload (`state`, `authorization`, `recovery`) to evidence without promoting a saved grant.
- `mergeIntegrationEvidence(...fragments)` — combine evidence fragments; a negative result is never erased by a later positive claim.
- `integrationHealthMarkdown(register)` — stable, secret-free table for diffs and reports.

## Current catalogue coverage

The catalogue is defined in code and includes every OAuth connector accepted by `connectors/store.ts` (notion, youtube, gmail, google_calendar, google_drive, slack, github, vercel), the Gmail fleet adapter, model providers (grok/xAI, gemini, openrouter, owner-saved custom providers, local Ollama runner), MCP surfaces (HTTP/command registry, built-in server, connected MCP), owner custom connections, the managed local browser worker, the OpenClaw loopback bridge, and the non-OAuth external surfaces that have their own adapters and breakers: research web search, media storage rotation (Drive/Dropbox/OneDrive), the GitHub repository watch (public API, rate-limit aware) and xAI voice/speech. Each of those rows still proves only **implemented** until runtime evidence supplies the higher levels.

Model providers that exist only as out-of-repo consumers (for example the legacy Python `team/provider_router.py` routes) are intentionally **not** listed here; they are documented in `tools/integrations/catalog.json` and are not app-runtime integrations.

## Repo-verified baseline (this branch)

At the time of writing, tests, typecheck and the endpoint/security gates pass on the repository checkout. That evidence applies to the **implemented** and **tested (unit/integration fixtures)** levels only. Live provider accounts, OAuth client secrets, API keys, a paired browser worker and a local OpenClaw gateway are all outside this checkout, so authenticated/operational claims for real accounts are **unknown** until a runtime supplies that evidence. The register must never be edited to claim otherwise.

## Self-diagnostics and unified capability view

[`src/lib/mind/integration-self-diag.ts`](../../src/lib/mind/integration-self-diag.ts) composes the register with the existing evidence shapes — OAuth connection status, saved model-provider records with lifecycle restrictions, MCP registry entries, the managed browser worker and the local OpenClaw bridge — into one pure, read-only report:

- `buildSelfDiagnosticReport(input)` returns `capabilities[]` (each with `usable`, a machine-readable `blockedReason`, its `health` reached level and its `nextEvidence`), the full health register, blocker counts and `anyOperational`.
- `selfDiagnosticSummary(report)` returns one secret-free operator line.

It performs no network calls and no writes. A saved but unverified MCP entry is `unverified`; a saved OAuth grant is usable only to open the connection flow and still reports `nextEvidence: "authenticated"` until provider evidence exists; an elapsed retry window no longer blocks; a recorded provider restriction or fresh `retryAt` does.

The managed-browser capability reports **allowed actions** (`start`, `recover`, `takeover`, `handback`, `follow`, `scroll`, `stop`, `frame`) separately from the **allowed origin allowlist** (`allowedOrigins`). A configured worker with actions but no allowed origins reports `no_allowed_origins`; a worker with origins but no actions reports `no_allowed_actions`. The owner diagnostics also include an OpenClaw capability. The bridge and its gateway token live on the owner's own computer, never in the server process, so the server reports `configured: null` (capability blocker `unverified`) and never claims the loopback bridge is configured or reachable; the browser's Bots and Agents panel performs the real loopback check.

Production callers wire the readers in through `collectSelfDiagnosticInput(ownerId, deps)` (each reader is independently optional and independently guarded, so a failing source contributes no evidence rather than poisoning the report) or through the owner-authenticated, read-only `integrationDiagnostics` server function (`src/lib/mind/integration-diagnostics-fns.ts`), which also lists any provider circuit currently pausing that owner. `GET /api/mind/mcp/servers?view=health` embeds a compact summary.

Local filesystem OAuth records (`connectors/store.ts` `toPublic`) now populate the same honesty fields as the durable path: `scopes`, `expiresAt`, `scopeEvidence` (provider / requested / unknown) and a time-derived `authorization` (`saved` until the recorded expiry passes, then `expired` with a note that the stored token must be renewed). An unparseable expiry is never treated as expired, scope lists are bounded/deduplicated/control-character free, and `not_configured`/`not_connected` statuses never fabricate expiry evidence.

See [resilience.md](resilience.md) for the circuit breaker and backoff behaviour that provider calls and catalogue discovery use.

## Relationship to other docs

- `docs/integrations/live-catalog-discovery.md` — discovery sources and the discoverable/connected/operational distinctions used by the marketplace.
- `docs/integrations/openclaw-local.md` — the local OpenClaw bridge setup and limits.
- `docs/GMAIL_MULTI_ACCOUNT.md` — Gmail mailbox and token-boundary rules.
- `docs/verification/endpoint-security.md` — which HTTP routes and RPC exports exist and how they are guarded.

## Media storage rotation and cloud file connections

Media storage rotation (`src/lib/mind/media/storage/`) resolves provider credentials through `resolveStorageToken`, which now reads OAuth-saved **encrypted** connection records (`accessTokenEnc`, decrypted with `CONNECTOR_TOKEN_SECRET`) instead of refusing them as "encrypted only". For Google Drive, an encrypted grant is renewed through the existing `resolveOAuthAccessToken` path before use, so an expired access token is refreshed rather than reported as disconnected. Plaintext env tokens (`MIND_GOOGLE_DRIVE_TOKEN`, `MIND_DROPBOX_TOKEN`, `MIND_ONEDRIVE_TOKEN`) still take precedence, and when the grant cannot be decrypted the status reports the honest reason (`CONNECTOR_TOKEN_SECRET` mismatch or reconnect) without echoing the token. The media cloud browse path (`media/cloud/connection.ts` `resolveCloudAccessToken`) applies the same rule: an encrypted local Drive record is renewed through `resolveOAuthAccessToken` first, then decrypted, instead of being refused with a developer-facing helper message.

## Google Drive native file exports

Attaching a native Google editor file from Drive (`media/cloud/drive.ts` `fetchGoogleDriveFile`) now exports it instead of refusing: Google Docs → Markdown, Google Sheets → CSV (both attach as text with the export suffix on the filename), Google Slides → PDF (returned as an honest `unsupported` binary, so the composer refuses it rather than pretending it can attach it). Folders and other unsupported Google types are refused before any download. The bounded size and binary-text checks are unchanged.

## GitHub public API rate limits

The GitHub repository watch (`github-repository-watch.server.ts`) reads the `x-ratelimit-reset` or `retry-after` header from a 403/429 response and reports the exact reset time in both the error text and a structured `retryAt` field (`Retry after <ISO>`). Without a reset hint it keeps the previous wording ("Retry after the reset window") and never invents a time. The watch still creates no empty research report on a rate-limited response.

- `voice:xai` is surfaced as a paused capability (`blockedReason: "circuit_open"`, kind `voice`) only while its owner-scoped voice breaker (`voice:session`, `voice:tts` or `voice:stt`) is open and unexpired; by default the register reports no voice capability row.

- `media:storage` and `github:repository-watch` are surfaced as paused capabilities (`blockedReason: "circuit_open"`, kinds `media-storage` and `github-watch`) only while their owner-scoped breakers (any of `storage:google_drive|dropbox|onedrive`, or `github:watch`) are open and unexpired; the register reports no row for either by default.

- `vision:analysis` and `nuance:live` are surfaced as paused capabilities (`blockedReason: "circuit_open"`, kinds `vision` and `nuance`) only while their owner-scoped breakers are open and unexpired. Vision aggregates `vision:image` and `vision:screenshot`; nuance reads `nuance:session`. By default the register reports neither row.

- `github:skill-source` is surfaced as a paused capability (`blockedReason: "circuit_open"`, kind `github-watch`) only while the process-wide GitHub skill-source breaker (`github:skill-source`) is open and unexpired; no row is reported by default.
- `paperclip:snapshot` (kind `paperclip-bridge`) is catalogued as the owner-bound Paperclip read-only bridge; it is surfaced as a paused capability (`blockedReason: "circuit_open"`) only while its breaker is open and unexpired.
- `notification:delivery` (kind `notification`) is catalogued as the workspace notification surface (Resend email + browser push, concealed text only); it is surfaced as a paused capability (`blockedReason: "circuit_open"`) only while `notification:email` or `notification:push` is open and unexpired.
- `media:generation` (kind `media-generation`) is catalogued as the xAI Grok Imagine image/video surface; it is surfaced as a paused capability (`blockedReason: "circuit_open"`) only while the owner's `media:imagine` or `media:video` breaker is open and unexpired.

## Notion turn breaker

`notion:turn` is a catalogue row backed by the built-in Notion read/search/append breaker (`owner:<id>:notion`, or `notion:api` when a turn has no owner). `integration-diagnostics-fns.ts` feeds that owner snapshot into `integrationCircuits["notion:turn"]` and `integration-self-diag.ts` emits a paused capability (`blockedReason: "circuit_open"`) only while it is open and unexpired, with the retry time in the note.

## Cross-provider failover readiness

`buildSelfDiagnosticReport` returns a `failover` block (`pausedProviders`, `usableProviders`, `survivesOutage`, `note`) derived from the model-provider capabilities. It reports whether an outage leaves another chat provider usable; it never reroutes a request and never claims an automatic switch.
