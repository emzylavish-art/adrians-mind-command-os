# PR #140 — Integration handoff (Account One)

**Branch:** `arena/a710c6f7-adrians-mind-command-os` (PR #140, OPEN · MERGEABLE · CLEAN, 25/25 checks pass)
**Tip:** `4d160fd2c7643350173c73e2b93478f9ca905edd` — 33 commits ahead of `origin/main`
**Merge status:** `origin/main` is already merged in (`70132ff`); no rebase needed.
**Verification at tip:** full suite 4395 tests / 4389 pass / 0 fail / 6 skipped; `tsc --noEmit` exit 0; `apex-guard --base origin/main` pass.

## What this PR is

The integration-resilience deliverable for Adrian's Mind OS: one shared, owner-scoped
circuit breaker (`src/lib/mind/integration-resilience.ts`) applied to every external
provider path, plus honest diagnostics and a health-register surface for paused states.

**Shared contract applied at every gated path**
- Keys are `owner:<id>:<family>[:<detail>]` — see table below.
- Admission happens **before** any request, reservation or dispatch.
- Failure is recorded only for upstream signals: HTTP 429/5xx, transport/timeout, and the
  explicit `rate_limited` / `network_failure` codes. Auth (401/403), validation, missing-key,
  empty-reply and caller-abort refusals never count.
- Success closes the circuit and resets the cooldown.
- While open, nothing is sent and the caller gets a paused message naming `retryAt`.
- Half-open trials are **leased** (bounded), so a crashed trial caller cannot wedge a breaker.

## Gated paths (by key)

| Key | Path | Entry point |
|---|---|---|
| `owner:<id>:<provider>` | Model provider dispatch | `provider-call.ts`, `turn.server.ts` |
| `owner:<id>:custom:<providerRowId>` | Owner custom connection | `custom-connection.ts`, `custom-connection-fns.ts` |
| `owner:<id>:mcp:<serverId>` | MCP HTTP + stdio servers | `mcp/registry.ts` |
| `owner:<id>:oauth:<connector>` | OAuth renewal + built-in Notion read | `connectors/token-refresh.ts`, `mcp/tools.ts` |
| `owner:<id>:oauth:<connector>` | Native connector reads | `native-connector-read.server.ts` |
| `owner:<id>:browser:worker` | Managed browser worker (`stop`/`recover` exempt) | `managed-browser.server.ts` |
| `owner:<id>:storage:<service>` | Media storage upload rotation | `media/storage/rotation.ts` |
| `owner:<id>:cloud:<source>` | Cloud Drive list/fetch/status | `media/cloud/http.ts`, `drive.ts` |
| `owner:<id>:gmail:<send\|read>` | Fleet Gmail adapter (send 5xx not counted) | `fleet-gmail.ts`, `fleet-connected-adapters.server.ts` |
| `owner:<id>:research:<configured\|xai>` | Research web search | `research.ts`, `xai-search.ts`, `research-service.server.ts`, `agent-research-tool.server.ts` |
| `owner:<id>:research:source` | Public source-page inspection for research evidence | `research-evidence.server.ts` |
| `owner:<id>:voice:<session\|tts\|stt>` | Voice HTTP routes, realtime secret fn, speakText/transcribeDictation fns | `voice/http.server.ts`, `voice/client-secret.ts`, `voice/stage-circuit.ts`, `server.ts` |
| `owner:<id>:vision:<image\|screenshot>` | OpenAI image analysis, xAI screenshot vision | `image-analyze.ts`, `image-analysis-dispatch.server.ts`, `adrian-pc.server.ts`, `pc-vision.server.ts` |
| `owner:<id>:nuance:session` | Nuance live session mint + status reads (end call exempt) | `nuance-live.ts`, `nuance-live.server.ts` |
| `owner:<id>:media:<imagine\|video>` | xAI Grok Imagine image generate/edit and video start/status | `media/imagine.ts`, `media/video.ts`, `media/imagine-http.ts` |
| `owner:<id>:github:watch` | GitHub repository watch | `github-repository-watch.server.ts`, `github-repository-watch.http.server.ts` |
| `owner:<id>:notion` | Built-in Notion read/search/append (process fallback `notion:api`) | `notion.ts`, `server.ts` |
| `owner:<id>:grok` | xAI chat: streaming, fleet Grok route, legacy RPC reply, dictation polish | `turn.server.ts`, `fleet-connected-adapters.server.ts`, `legacy-turn.server.ts`, `whisper-flow/llm-refine.ts` |

## Diagnostics and health register

- `integration-health-register.ts` — 35 catalogue rows, `IntegrationKind` extended with
  `research-search`, `media-storage`, `github-watch`, `voice`, `paperclip-bridge`, `notification`, `media-generation`, `notion-turn`; rows added for
  `research:search`, `media:storage`, `github:repository-watch`, `voice:xai`, `github:skill-source`, `paperclip:snapshot`, `notification:delivery`, `media:generation`, `notion:turn`.
- `integration-self-diag.ts` — emits a paused capability (`blockedReason: "circuit_open"`)
  **only while** the matching breaker is open and unexpired: `research:search`,
  `voice:xai`, `media:storage`, `github:repository-watch`, `gmail:fleet-adapter`, `github:skill-source`, `paperclip:snapshot`,
  `custom:connection`, `notification:delivery`, `media:generation`, `notion:turn`. Never emitted by default.
- `integration-diagnostics-fns.ts` — aggregates the per-stage owner snapshots into
  `integrationCircuits` with the latest `openUntil`.
- Docs: `docs/integrations/resilience.md`, `docs/integrations/health-register.md`,
  `docs/mcp-registry-contract.md`.

## Bugs fixed along the way

- Half-open trial had no lease → breaker could wedge open forever. (`ed8207c`)
- Storage status showed a fabricated `…-placeholder@example.com` for env-token accounts. (`d44594f`)
- GitHub watch ignored the exact rate-limit reset it had parsed. (`0ac19be`)
- `mcpResultCode` lost `circuit_open` on paused servers. (`b80f490`)
- OAuth renewal forced `reconnect_required` on provider outages (now transient). (`970f8ff`)
- Native Google Docs/Sheets export for attachments; OAuth-encrypted Drive grants decrypted
  for media browse and storage rotation. (`00a6486`, `b96f077`, `c0e4c31`)

## Merge reconciliation (main → branch, commit `70132ff`)

`origin/main` had advanced independently. Six conflicting files were resolved keeping both
sides:

- `connectors/token-refresh.ts` — kept OAuth circuit admission + main's Gmail-aware claim key.
- `connectors/token-recovery.test.ts` — kept circuit tests, gave fixtures main's
  `externalAccountId`/`accountId`, added main's Slack revoke test.
- `fleet-gmail.ts` — kept breaker admission + main's refreshed-`accessToken` path.
- `managed-browser.server.ts` — took main's Hyperbrowser cloud worker + approved origins,
  kept breaker options/admission.
- `pc-vision.server.ts` — kept main's `redirect: "error"` + our breaker recording.
- `fleet-connected-adapters.server.ts` — took main's Gmail deps + re-attached `circuits`.

## APEX gate coverage

CI runs `node scripts/apex-guard.mjs --base origin/main`, which requires **one** record
covering the entire PR diff. `.apex/records/integration-pr140-delivery.json` covers the exact
58 engineering files changed against main. All per-wave records remain alongside it.

## Acceptance checklist for Account One

- [ ] PR #140 checks are green (25/25) — confirmed at `4d160fd`.
- [ ] Merge `arena/a710c6f7-adrians-mind-command-os` → `main` (mergeable, clean).
- [ ] After merge, no branch-only secrets or `.env` changes were introduced.
- [ ] `docs/integrations/resilience.md` + `health-register.md` reflect the merged state.
- [ ] Nothing left uncommitted on the branch (working tree clean at handoff).

## Deliberately out of scope (not loose ends — documented boundaries)

- `src/lib/auth/account-mail.server.ts` Resend send has no breaker (auth mail should not be blocked).
- Loopback / companion / same-origin fetches intentionally ungated (`kimi/hosted/*`,
  `voice/composed-browser.ts`, `chat-share-client.ts`).
- `resolveStorageToken` refreshes OAuth only for `google_drive` (Dropbox/OneDrive refresh not wired).
- `providerBoardCards` was removed from `selection-routing.ts` (it had no production caller; `UNWIRED_PROVIDERS` stays because `isUnwiredProvider`/`legacyProviderOption`/`gateTurn` use it).
- OpenClaw evidence `configured: null` is intentional; cross-provider failover is reported as a read-only diagnostic (`failover` block), never an automatic reroute.
- Circuit state is process-local and per owner; GitHub reset window capped by `maxCooldownMs`.
- No parallel subagent tooling exists in the sandbox — work was sequential single-operator.
