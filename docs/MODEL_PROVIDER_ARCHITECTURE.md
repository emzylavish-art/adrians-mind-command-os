# Model provider architecture

Interactive providers—including Groq, OpenAI, Anthropic, Gemini, OpenRouter,
and compatible APIs—use the existing owner-scoped encrypted BYOK registry in
`src/lib/mind/ai-provider-config.server.ts`. Provider choices and presets live
in `src/components/mind/ai-provider-connections.tsx`; credentials are never
returned to the browser.

Groq uses the existing OpenAI-compatible preset
`https://api.groq.com/openai/v1`. The selected model comes from that owner's
saved connection and model catalogue. Ordinary text chat uses the existing
provider adapter. Bounded Agent tool calls use the saved connection's
server-side encrypted credential only when the selected model profile
explicitly declares `supportsTools: true`; each round retains its existing
owner, stop, context, budget, dispatch and receipt checks.

OpenRouter remains a distinct owner-saved connection. Its `:free` route is
validated against the saved model profile's zero-price evidence and retains
the zero-price routing constraint. A `:free` suffix alone does not prove
availability or quota.

The owner-authorized workspace registry also exposes `Build.list_tasks` as a
read-only capability. It reads only tasks from the project snapshot that the
conversation-context policy has already selected, ignores archived projects,
returns a bounded list, and honours the workspace tool-permission switch.
It cannot create, update or delete tasks; those actions continue through their
separate review and approval path.

The owner can independently revoke `list_projects`, `list_chats`, `search_notes`, `search_files`, `list_project_tasks`, `list_agents`, `list_schedules` and `research_web` from Settings → Safety → Tool permissions. Missing legacy flags remain enabled for compatibility, while explicit false values survive normalization, account deltas, conflict resolution and cross-device reconciliation. Each executor checks its own setting; Research is withheld from the model when its provider permission is off. These grants cover only the described read operations and do not create any write authority.

The Agent run also offers owner-scoped `Agents.list` and `Scheduled.list` inventory reads. These re-read the authenticated owner's snapshot at execution time and return only limited summaries: agent name/role/description, and schedule name/enabled state/next-run time/timezone/last status. Agent instructions and knowledge, schedule instructions, credentials, run/chat/agent IDs, leases and execution controls are excluded. Both operations are read-only and stop when the account emergency stop is active.

The `Research.search` Agent capability reuses the same configured-search or xAI web-search provider path as the Research server function. It accepts one query of at most 300 characters, is omitted in free-only mode, enforces the per-account search and shared dispatch/financial reservation limits, reloads the authenticated owner's Research permission before the tool executes and again immediately before provider dispatch, rechecks emergency stop before dispatch and before presenting a result, and conservatively retains unknown-cost reservations. A revocation or stop activated mid-run prevents dispatch or withholds the completed result. The returned source list is provider-supplied evidence only; it is not independently verified. Research query text is sent to the configured provider, and private workspace excerpts must never be copied into those queries.

Environment-managed xAI and separately configured server routes remain
distinct from interactive owner BYOK credentials. A saved Groq connection
must not fall back to a global `GROQ_API_KEY`, another model, or another
provider when it is unavailable.
