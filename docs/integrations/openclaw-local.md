# OpenClaw local runtime for Adrian's Mind OS

**Integration:** Optional local research agent under Bots and Agents  
**Upstream:** [openclaw/openclaw](https://github.com/openclaw/openclaw)  
**Pinned package:** `openclaw@2026.12.7`  
**License:** MIT (retain the upstream license and notices)  
**Execution target:** The owner's computer or an owner-controlled VPS. Local installation is simplest; VPS access must use an SSH tunnel and loopback-only listeners. No Mind OS production worker is required.

## What this integration is

OpenClaw is a separate, self-hosted local Gateway and agent runtime. Adrian's Mind OS remains the identity, owner workspace, Research Library, approval boundary and product UI. The dedicated OpenClaw agent is named `adrian-research`; it is not allowed to become a second owner identity or to execute implementation work.

The website does **not** vendor the OpenClaw source tree or load its package into the Vite server. It installs the pinned official CLI globally on the local computer and connects through a small, loopback-only bridge in this repository. This avoids bundling the full upstream runtime into the website build.

OpenClaw itself is MIT-licensed and free to install. Model inference is a separate matter: a local model can avoid API charges but uses local CPU/GPU/RAM; cloud models still follow the provider's billing and free-tier quotas. An OpenRouter `:free` label is not a promise of unlimited throughput.

## Important fork status

This PR does **not** claim to have forked `openclaw/openclaw`. The connected GitHub app exposes repository contents/branch/commit/PR write operations but not a repository-fork/create-repository operation, so it cannot create a genuine GitHub fork from this session. The integration uses the official, version-pinned npm distribution and links to the upstream source. A fork can be created later through the GitHub UI/API by an account with that permission; no upstream OpenClaw files are copied into this repository.

## Install on Windows

Use Node.js **24.24.0 or newer** (the upstream project supports Node 24 and recommends a current patched release). From a checkout of Adrian's Mind OS:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\scripts\openclaw\install-openclaw.ps1
```

The installer checks Node and npm, installs the pinned `openclaw@2026.12.7` CLI if it is missing, and runs `openclaw onboard` only when there is no existing config. It does not replace an existing `~/.openclaw/openclaw.json`, set up a paid key, or create a cloud service.

## Install on macOS / Linux

Install Node.js 24.24.0 or newer and Git, then install the pinned official CLI:

```sh
npm install --global openclaw@2026.12.7
openclaw onboard
openclaw --version
openclaw doctor
```

Complete the official onboarding once. If an OpenClaw configuration already exists, preserve it and merge the dedicated `adrian-research` agent and loopback Gateway settings below rather than replacing the file.

## Configure a dedicated research agent

First run `openclaw onboard` and confirm the Gateway works locally. Choose a model you already have permission to use. For zero API usage, configure a local provider supported by your OpenClaw install (for example, an Ollama model). For OpenRouter, select a current free model and understand that upstream model/provider quotas may still throttle or stop it.

Merge the following policy into your existing `~/.openclaw/openclaw.json`. It is a **JSON5 configuration example**, not a command and not a complete replacement file. Keep unrelated model, channel and auth settings. OpenClaw validates its configuration strictly; run `openclaw doctor` after merging.

```json5
{
  gateway: {
    mode: "local",
    bind: "loopback",
    port: 18789,
    auth: { mode: "token" },
    http: {
      endpoints: {
        chatCompletions: { enabled: true },
      },
    },
  },
  agents: {
    entries: {
      "adrian-research": {
        workspace: "~/.openclaw/workspace-adrian-research",
        tools: {
          profile: "minimal",
          deny: [
            "gateway",
            "cron",
            "nodes",
            "sessions_spawn",
            "sessions_send",
            "sessions_list",
            "sessions_history",
            "sessions_search",
            "session_status",
            "openclaw",
            "group:automation",
            "group:runtime",
            "group:fs",
            "group:web",
            "browser",
            "web_search",
            "web_fetch",
            "exec",
            "process",
            "read",
            "write",
            "edit",
            "apply_patch",
            "memory_search",
            "memory_get",
          ],
          exec: { security: "deny", ask: "always" },
          elevated: { enabled: false },
        },
      },
    },
  },
}
```

This keeps the Gateway local and restricts only the dedicated research agent. Its policy denies browser/web access, filesystem reads and writes, shell/process execution, session history/search/messaging, gateway control, scheduling, nodes and cross-agent orchestration. The existing default OpenClaw agent's tool policy is not changed by this example. A GitHub MCP/plugin is not required for public repository research: the local bridge fetches metadata, eight recent commits, up to eight open pull requests/issues, the default-branch tree, and up to five bounded source/configuration files, then passes those records and exact source URLs to the agent. The bridge permits one GitHub research run every thirty minutes to respect unauthenticated public API limits. Private repositories return a clear inaccessible response; no GitHub token is requested or stored. A future private-repository adapter must use an owner-scoped read-only token and never add write scopes.

Do not grant this agent `exec`, `process`, `write`, `edit`, `apply_patch`, `gateway`, `cron`, `sessions_spawn`, or unrestricted browser/computer access. The local repository research watcher in Adrian's Mind OS already reads public GitHub REST endpoints without an AI model; OpenClaw is an optional deeper analysis layer.

## Optional browser runtimes

Hyperbrowser publishes a separate local stdio MCP package at [hyperbrowserai/mcp](https://github.com/hyperbrowserai/mcp). It runs with `npx hyperbrowser-mcp` and requires a locally held `HYPERBROWSER_API_KEY`. Its tools include webpage scrape/crawl/extraction, screenshots and browser-agent actions. This is **not** a remote HTTP MCP URL and cannot be pasted into Adrian's existing remote MCP endpoint form. A separately reviewed local stdio bridge is required.

Tiny Browser is a different project: its Chrome extension talks to a local Node HTTP/WebSocket bridge and CLI. Its documented CLI assumes shell access. Do not give the `adrian-research` agent unrestricted `exec`/shell permission to make Tiny Browser work. A dedicated browser adapter must expose a narrow allowlist of actions, bind to loopback, authenticate the paired device, restrict target origins and record screenshots/action receipts.

Neither browser runtime is enabled by this setup document. Both require a separate reviewed installation and configuration on the local computer.

## Start the Gateway and bridge

Open PowerShell window 1 and start the Gateway:

```powershell
openclaw doctor
openclaw security audit
openclaw gateway
```

In terminal / PowerShell window 2, run the secure local launcher from your Adrian's Mind OS checkout:

```sh
npm run openclaw:bridge:secure
```

It prompts for the Gateway token with terminal echo disabled and passes it only to the child bridge process. The token is not typed into the website, saved in browser storage, or written to the repository. The lower-level `npm run openclaw:bridge` command remains available for operators who already inject the token through a local process manager.

The bridge listens only on `127.0.0.1:18790`, reads a bounded public GitHub evidence snapshot, then forwards a fixed, read-only analysis request to `http://127.0.0.1:18789/v1/chat/completions` using the fixed agent target `openclaw/adrian-research`. Each GitHub run reads repository metadata, recent commits, open pull requests, open issues, a default-branch tree, and no more than five text source/configuration files. It accepts only the configured Adrian Mind OS web origins, limits request size and rate, and does not offer arbitrary Gateway routes, agent IDs, model overrides, or request headers.

Every bridge response now carries a stable `code` alongside its human `error` text (`ok`, `origin_not_allowed`, `route_not_found`, `gateway_token_not_configured`, `rate_limited`, `body_invalid`, `repository_invalid`, `task_invalid`, `evidence_too_large`, `gateway_unreachable`, `gateway_http_error`, `gateway_invalid_json`, `gateway_empty_reply`, `gateway_timeout`, `output_too_large`). `GET /health` also returns process-local `metrics` counters (`healthChecks`, `researchRequests`, `researchSucceeded`, `researchRateLimited`, `researchRejected`, `researchFailed`, `gatewayFailures`). Counters are integers only — never repository text, request bodies or the Gateway token — and reset when the local process restarts.

The token does **not** enter the browser. The upstream OpenAI-compatible Gateway endpoint treats a bearer token as full operator access, not a narrow chat-only credential. That is why the bridge is local, restricts the route and agent target, and keeps the secret in the local Node process. Keep the Gateway bound to loopback, retain token authentication, and never expose port 18789 or 18790 to the public internet. Do not add `allowedOrigins: ["*"]`, `gateway.auth.mode: "none"`, or a LAN/public bind.

### Optional VPS deployment through SSH

A VPS is supported only when you control it and run both the OpenClaw Gateway and Adrian bridge on that VPS. Keep both services bound to `127.0.0.1` on the VPS. From the computer running the Adrian's Mind OS browser, open an SSH tunnel:

```sh
ssh -N -L 18790:127.0.0.1:18790 your-user@your-vps-host
```

Leave the tunnel open while using the feature. The browser reaches the forwarded local port `127.0.0.1:18790`; the bridge reaches the VPS Gateway over its own loopback interface. Do not publish ports 18789 or 18790 in the VPS firewall, reverse proxy, or public interface. Use SSH keys, restrict the VPS account, and keep the Gateway token only in the bridge process environment on the VPS. This path has not been live-tested from this repository; the UI must show disconnected until the health probe succeeds through the tunnel.

The defaults allow:
- `https://adrians-mind.vercel.app`
- `http://localhost:8080`
- `http://127.0.0.1:8080`

For a different trusted Mind OS origin, set `ADRIAN_MIND_ORIGINS` to a comma-separated exact-origin list **in the local bridge process**. Do not use wildcards.

## Use it in Adrian's Mind OS

Open **Bots and Agents → OpenClaw · Local research agent** in a browser on the **same computer** as the Gateway and bridge. Check local Gateway health, enter a public `owner/repository`, and run the read-only analysis. The local bridge retrieves the source records and passes the bounded snapshot to the fixed OpenClaw agent. Use **Save analysis to Research Library** to re-fetch the server-side GitHub evidence and save a new owner-scoped report revision. The report keeps the local agent synthesis separate from the four server-inspected GitHub observations; additional source URLs from the local bridge are retained as discovered references, not server-verified file excerpts. The **GitHub research watch** in Research Library can also invoke the local OpenClaw agent on each scheduled check (enabled by default) and save the synthesis together with refreshed GitHub evidence. If the local bridge is unavailable or still in its 30-minute cooldown, the raw GitHub snapshot is still saved and the UI reports that the local synthesis was skipped.

The app page cannot start a background process on the PC. Keep both the OpenClaw Gateway and bridge running while using the local agent. A browser tab cannot continue local checks after it is closed, the computer sleeps, or the browser process exits. The Research Library watcher pauses while the tab is hidden and resumes when it becomes visible again. For independent overnight checks, a local scheduled task/daemon on the PC would need to be installed and explicitly configured; this PR does not silently create that persistent task.

`127.0.0.1` means the device running the browser. If Adrian's Mind OS is open on an iPad, the loopback bridge URL points to the iPad, not to a separate Windows PC. This bridge intentionally does not bind to a LAN address as a workaround.

## Costs and limitations

- OpenClaw package/runtime: MIT, no OpenClaw hosting fee.
- Raw GitHub repository snapshots: unauthenticated public GitHub API; subject to public rate limits and do not use a model. The optional scheduled OpenClaw synthesis uses the local Gateway's configured model.
- OpenClaw analysis: costs depend on the Gateway's configured model. Use a local model for no inference API charge, or respect the connected provider's limits. Do not interpret a free model's quota as unlimited.
- This agent integration is research-only. It cannot commit, push, edit the repository, create/merge a PR, or deploy. Adrian must explicitly issue **Execute** through a separate, reviewed implementation workflow.
- The OpenClaw endpoint's full operator bearer-scope behavior is an upstream security property; keep the bridge local and preserve the restricted per-agent tool policy.

## Upstream references

- [OpenClaw source and MIT license](https://github.com/openclaw/openclaw)
- [OpenAI-compatible Gateway API](https://github.com/openclaw/openclaw/blob/main/docs/gateway/openai-http-api.md)
- [Gateway tool permissions and per-agent profiles](https://github.com/openclaw/openclaw/blob/main/docs/gateway/security/tool-permissions.md)
- [Hardened Gateway baseline](https://github.com/openclaw/openclaw/blob/main/docs/gateway/security/hardened-baseline.md)
- [Gateway security overview](https://github.com/openclaw/openclaw/blob/main/docs/gateway/security/index.md)
