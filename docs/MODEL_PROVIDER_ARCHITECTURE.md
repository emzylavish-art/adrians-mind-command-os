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

Environment-managed xAI and separately configured server routes remain
distinct from interactive owner BYOK credentials. A saved Groq connection
must not fall back to a global `GROQ_API_KEY`, another model, or another
provider when it is unavailable.
