# Live integration and plugin discovery

Adrian's Mind OS now combines five discovery sources in the Connections marketplace. These are catalog sources, not runtime credentials or permission grants.

## Sources

| Source | Refresh | Search behaviour | What it proves |
|---|---|---|---|
| Curated publisher directory | Versioned with the app | Name, aliases, category and curated description | A publisher/product is known to the UI; not that it is connected |
| Official MCP Registry | Live on search; cursor-paginated | The registry's `search` parameter is a server-name substring search. The `New & updated` view uses `updated_since` for the previous seven days | An active/latest MCP server metadata record exists. Its transport and required headers still need compatibility review |
| Pipedream component source tree | On first access and after a six-hour in-process cache TTL; manual Refresh bypasses the cache | Component slug/name; curated descriptions for reviewed records | A public component source directory exists. The package is not installed, imported or executed |
| APIs.guru OpenAPI directory | On first access and after a six-hour in-process cache TTL; manual Refresh bypasses the cache | API ID, title, category, description and version | A public OpenAPI specification is discoverable. It is not proof that authentication, write operations or the whole API are supported |
| Public NPM registry | Live query on search; six-hour per-query in-process cache | Package name, description and keywords; bounded pagination | A public package is published. It is unreviewed metadata, not a verified connector or permission to install code |

The marketplace refreshes the Pipedream and APIs.guru sources on first access and then automatically every six hours while the directory is mounted and the browser tab is visible. It also checks for an overdue refresh when the tab returns to the foreground. The source fetch pauses when the marketplace is unmounted, the browser is closed or the device sleeps. The server keeps the last successfully read catalogue in memory for the lifetime of the instance. When a live refresh fails it serves the most recent cached value, or the bundled file snapshot on a cold instance, and displays that state and warning in the UI. Bundled snapshots can be refreshed for release maintenance with `node scripts/refresh-component-catalog.mjs` and `node scripts/refresh-api-directory.mjs`; the marketplace does not depend on those scripts running during a deployment.

The MCP Registry's own reference describes `search` as a server-name substring match and recommends a subregistry for advanced filtering. Therefore the MCP tab is not represented as a full description/capability search. The API-spec index searches descriptions and versions supplied by APIs.guru; the component catalogue searches source names and metadata available from the Pipedream tree; public NPM search matches package names, descriptions and keywords.

## Connection and execution states

The marketplace must preserve these distinct states:

1. **Discoverable** — a source catalog contains a name or specification.
2. **Reviewed** — the source, publisher identity, package and license have been checked.
3. **Installable** — an actual compatible runtime/adapter and required configuration are known.
4. **Connected** — an owner-scoped credential or server endpoint has been saved.
5. **Authenticated** — a live handshake or provider authorization check succeeded.
6. **Operational** — the actual approved operations have passed a safe smoke test.
7. **Tool-enabled** — current schema and model capability evidence permits the tools to be exposed to an agent.

A card must not be marked Connected, Authenticated, Operational or Tool-enabled merely because a catalogue returned it.

## Safe defaults

- Catalogues contain metadata only. They do not install NPM packages, run downloaded code, connect arbitrary endpoints, or grant model tools.
- MCP setup accepts only the transports and authentication forms implemented by the client. Local stdio MCP servers require a separately paired local bridge; they are not valid remote Streamable HTTP endpoints.
- OpenAPI import is deliberately limited to reviewed HTTPS GET operations. OAuth flows, arbitrary custom auth, write operations and complex request bodies need a separate adapter, explicit scopes and tests.
- Each model sees only operations allowed for the owner and confirmed by the selected model's current tool-capability record.
- Provider keys and integration credentials remain in the existing encrypted owner-scoped stores. Catalog metadata never contains API keys.
- The global search aggregates the available sources, but no directory can guarantee that every integration in the world is indexed or usable. A new source provider can be added without changing the connection runtime; a new execution protocol still needs a reviewed adapter.

## Browser integrations

- **Hyperbrowser hosted MCP** — Adrian can connect directly to `https://mcp.hyperbrowser.ai/mcp/web` using the provider's hosted OAuth 2.0 / Streamable HTTP service. No VPS, local stdio process or API key is required. The connection requests only `mcp:tools` and stores the public OAuth client ID plus encrypted owner-scoped access/rotating refresh tokens. Access tokens are short-lived and are refreshed by the existing token-renewal path.
- The automatic agent tool loop exposes only `search_web`, read-only `web_fetch` (the interactive `actions` field is removed and rejected), bounded `crawl_website` (up to 10 pages / depth 3) and single-URL `extract_json_from_webpage`. The multi-step `run_browser_task`, interactive browser actions and account-management tools are not exposed as automatic model tools; they require a separate owner-approved action. Hyperbrowser usage is subject to account credits, quotas and provider limits; discovery and OAuth do not make usage unlimited or free.
- **Tiny Browser** — the listed Chrome extension, local Node HTTP/WebSocket bridge and CLI require installation on the same computer; its CLI assumes the agent can execute shell commands. Do not give the research agent unrestricted shell access merely to use it. A dedicated allowlisted local HTTP adapter is needed before Mind OS can expose it safely.
- **Browserbase MCP** — a separate cloud-browser MCP server requiring its own Browserbase credential. It is not Hyperbrowser.
- **Playwright** — an automation/test library, not a hosted service or ready-made Mind OS integration. A local/managed runtime and adapter are required.

The ChatGPT session's Hyperbrowser control is separate from the Hyperbrowser integration inside Adrian's Mind OS. A directory entry does not make the ChatGPT browser tool available to this assistant. To use Hyperbrowser from this session, the browser-control capability or authenticated local SDK/API bridge must actually be available in the session.

## Cost and continuity

Public metadata discovery does not require a paid aggregator account. It does not make upstream service usage free. A browser provider, model or connected API can still require an account, quota, API key or paid usage. Hyperbrowser's current public page advertises starter credits; those credits are not an unlimited free browser service.

The catalog caches are per server instance and may be lost on a cold start or instance replacement. The source fetch runs again when needed. A future shared persistent cache or scheduled catalog worker can reduce repeated upstream calls at larger scale, but must not modify production database state without a separately approved migration.
