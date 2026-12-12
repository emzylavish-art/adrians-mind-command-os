# Browser workspace

## Driver

`scripts/mind-browser.mjs` launches Playwright Chromium. It accepts http(s) URLs and refuses `file:` URLs and URLs with credentials. A `data:` HTML document is allowed only when `MIND_BROWSER_ALLOW_DATA=1`, which the unit test sets. The product server does not set that flag.

The test opened `data:text/html` with title Pier and body text "Water is low." That is a real Chromium launch, not a screenshot fixture.

## Product button

Tools → Open page calls `inspectWebPage`, which requires a signed-in owner, respects emergency stop, rate-limits to 6 per minute, and spawns the script. The button was not clicked during smoke. No public website was fetched during tests.

## Hyperbrowser integrations (two distinct capabilities, no VPS)

### Hosted MCP research tools

Connected → Hyperbrowser uses the hosted Streamable HTTP endpoint `https://mcp.hyperbrowser.ai/mcp/web` and a public OAuth client registered against the provider's authorization-server metadata. This capability does not require a local stdio process, a VPS, or a customer API key. The OAuth callback uses the canonical production origin so the owner's production session cookie remains on the same host.

The grant requests only `mcp:tools`. Adrian's automatic agent adapter admits `search_web`, a URL-only `web_fetch`, bounded `crawl_website` (maximum 10 pages and depth 3), and single-URL `extract_json_from_webpage`. It rejects the interactive `web_fetch.actions` field, unsupported parameters, non-HTTPS URLs, and private/local destinations. `run_browser_task`, cloud browser sessions, sandboxes, and account administration are not exposed as unattended MCP tools. Interactive browser work requires a separate owner-approved workflow.

The OAuth client ID is public metadata. Access and rotating refresh tokens remain encrypted in the existing owner-scoped OAuth store; the generic MCP registry stores only a generation-bound service record, never a bearer token. Disconnect removes the owner grant and its service record.

### Hosted cloud Chrome sessions

The separate cloud-session runtime uses Hyperbrowser's official API (`POST /api/session` with the `x-api-key` header), then connects Playwright over the returned CDP WebSocket endpoint. The session is hosted by Hyperbrowser; Adrian does not require an app-owned browser VM or VPS. The owner's API key is saved in `mind_hyperbrowser_credentials`, encrypted with `CONNECTOR_TOKEN_SECRET`, and never returned to the browser. Session WebSocket and live-view credentials are encrypted separately in `mind_hyperbrowser_cloud_sessions`.

The user reviews and approves each HTTPS origin before a session is created. Top-level navigation away from that origin is blocked; the app does not grant shell access, persistent profiles, proxying, stealth mode, CAPTCHA solving, downloads or arbitrary browser tasks. Each session is capped at 15 minutes and only one active managed browser session is allowed per owner. Use the explicit Stop/Close control; emergency stop also attempts to close the active cloud session. Session receipts are stored with the owner-bound managed-browser state.

Browser time consumes Hyperbrowser account credits. The UI warns before launch; no proxy or CAPTCHA charges are enabled by this adapter. The API key is user-provided in Settings → Browser. A saved key only proves encrypted storage/readback, not provider authentication. The first real session is the credential/permission check. Never put the key in chat, logs, source, screenshots or Notion. Apply migration `0040_hyperbrowser_cloud_browser.sql` after `0039_hyperbrowser_mcp_oauth.sql` before enabling this path.

Browser sessions do not save signed-in cookies between sessions. Do not enter sensitive credentials or perform irreversible transactions in this managed browser unless a separate task review explicitly authorizes them. Use a personal browser for sensitive sign-in and form submission.

## Agent tool

The browser tool on an agent does not call the script by itself. The worker opens a page only when a driver function is passed in, after approval. The Runs screen does not pass a driver, so an agent browser step waits instead of faking a screenshot.

There is no live video of a remote browser.
