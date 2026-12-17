# Integrations

This is the human overview. The evidence-based per-integration register — implemented → configured → authenticated → tested → operational — lives in [docs/integrations/health-register.md](integrations/health-register.md). An adapter existing in the repository does not mean a connection works.

| Integration | What exists in this repository | Honesty boundary |
|---|---|---|
| Notion | Dedicated OAuth routes (`/api/mind/oauth/notion/*`), read/write turn path, workspace selection, recovery records. | A saved workspace authorization is not proof of page access or write permission. Append requires an OAuth grant. |
| Gmail | OAuth (dynamic connector routes), multi-account rules, owner-approved fleet adapter for read and send. | Sending requires exact recipient/subject/body review. Tokens stay server-side. |
| Google Drive | OAuth + bounded file listing check in status; native read adapter. | A stored grant is downgraded when Drive refuses the token. |
| Google Calendar, YouTube | OAuth + native read adapters. | Scope and verified account identity are required before a read. |
| Slack | OAuth authorization only. | No workspace read/write adapter is implemented. |
| GitHub | OAuth with identity verification, public repository research watcher, owner-gated repository tooling. | Public API research is read-only; no code edit/merge/deploy. |
| Vercel | OAuth with credential delegation bound to one reviewed MCP origin. | The delegated bearer travels only to the reviewed Vercel resource and matching grant generation. |
| Hyperbrowser | OAuth dynamic registration for hosted MCP (`/api/mind/oauth/hyperbrowser/*`) plus encrypted cloud browser sessions (`migrations/0039`–`0040`). | Requires migration readiness and `CONNECTOR_TOKEN_SECRET`; stop paths confirm provider shutdown even when saved endpoints cannot decrypt. |
| Model providers | xAI/Grok, Gemini, OpenRouter (free models only), owner-saved OpenAI-compatible connections, local Ollama runner; catalogue discovery and lifecycle restrictions. | No provider is silently substituted. Restrictions (rejected credentials, billing, rate limit) block and suggest review. |
| MCP | Owner registry (HTTP/command, DNS pin, manual redirects), built-in server, connected MCP, SSRF and schema checks. | A registered server is not a tested server; tool calls are individually reviewed. |
| Custom connections | Owner-saved registry/API connections with fixed origins, timeouts, size caps and token redaction. | Discovery success is not an executed tool call. |
| Browser | Managed local browser worker with a narrow permission model (`open` only in the personal environment); read-only research bridge. | Inspect/download/submit are refused locally; cloud interaction needs a paired worker. |
| OpenClaw | Loopback-only local bridge for a dedicated read-only research agent, bounded GitHub evidence. | Local gateway credentials never reach the browser; no automatic retry. |

Anything not listed above is not implemented as an app-runtime integration in this repository and must not be presented as connected. Discoverable marketplace listings (APIs.guru, Pipedream, NPM, MCP registry) are metadata sources, not connectors.

See also: `docs/integrations/live-catalog-discovery.md`, `docs/integrations/openclaw-local.md`, `docs/GMAIL_MULTI_ACCOUNT.md`, `docs/timeouts.md`.
