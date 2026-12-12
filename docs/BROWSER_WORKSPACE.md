# Browser workspace

## Driver

`scripts/mind-browser.mjs` launches Playwright Chromium. It accepts http(s) URLs and refuses `file:` URLs and URLs with credentials. A `data:` HTML document is allowed only when `MIND_BROWSER_ALLOW_DATA=1`, which the unit test sets. The product server does not set that flag.

The test opened `data:text/html` with title Pier and body text "Water is low." That is a real Chromium launch, not a screenshot fixture.

## Product button

Tools → Open page calls `inspectWebPage`, which requires a signed-in owner, respects emergency stop, rate-limits to 6 per minute, and spawns the script. The button was not clicked during smoke. No public website was fetched during tests.

## Hosted Hyperbrowser (no VPS)

Connected → Hyperbrowser uses the hosted Streamable HTTP endpoint `https://mcp.hyperbrowser.ai/mcp/web` and a public OAuth client registered against the provider's pinned authorization-server metadata. It does not require a local stdio process, a VPS, or a customer API key. The OAuth callback uses the canonical production origin so the owner's production session cookie remains on the same host.

The grant requests only `mcp:tools`. Adrian's automatic agent adapter admits `search_web`, a URL-only `web_fetch`, bounded `crawl_website` (maximum 10 pages and depth 3), and single-URL `extract_json_from_webpage`. It rejects the interactive `web_fetch.actions` field, unsupported parameters, non-HTTPS URLs, and private/local destinations. `run_browser_task`, browser-session controls, sandboxes, and account administration are not exposed as automatic tools. They remain outside the unattended read-only route and must use an owner-confirmed workflow.

The OAuth client ID is public metadata. Access and rotating refresh tokens remain encrypted in the existing owner-scoped OAuth store; the generic MCP registry stores only a generation-bound service record, never a bearer token. Disconnect removes the owner grant and its service record. Provider credits and quotas still apply.

## Agent tool

The browser tool on an agent does not call the script by itself. The worker opens a page only when a driver function is passed in, after approval. The Runs screen does not pass a driver, so an agent browser step waits instead of faking a screenshot.

There is no live video of a remote browser.
