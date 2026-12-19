# Skill Forge

Skill Forge is an additive, owner-scoped capability catalog. It does not replace repository instruction skills, the MCP registry, the Permission Center, the managed-browser service, or the existing orchestrator. **A listing is data, not proof of a callable integration.** Descriptions and harvested text are untrusted metadata and never grant permissions.

## Registry format

The seed catalog is [`src/lib/mind/skills/catalog.json`](../src/lib/mind/skills/catalog.json); its type and validation rules are in `src/lib/mind/skills/registry.ts`. The server-only `src/lib/mind/skills/catalog-text.ts` loader accepts JSON or safe, size-bounded YAML (duplicate mapping keys rejected in both formats, YAML aliases capped), then applies the same typed validation. Keeping the YAML parser out of the shared registry avoids adding parser code to browser bundles. Owner runtime edits are persisted as validated catalog records. Each record contains:

- stable `id`, `name`, primary `category`, optional `secondaryCategories`, `subcategory`, and an owner-facing description;
- `platform`, `sourceUrls`, and a typed `endpoint` (`link`, `mcp`, `http`, or an allowlisted native adapter);
- credential **names only**, permission scopes, risk, cost basis, rate limit metadata, health, and `lastVerifiedAt`;
- fallback skill IDs, an `enabled` flag, review state (`accepted`, `pending`, `rejected`), and model-route preference metadata.

The ten allowed category IDs and their subcategory vocabularies are in `SKILL_CATEGORIES`. Money, rate limits, and provider health default to unknown/unverified. The current seed has 20 representative entries. Most are `link_only`; this is intentional and does not imply an API or MCP adapter exists. Hyperbrowser is wired only to the existing `managed-browser` server adapter; it remains disabled and requires an explicit scope grant and exact-action approval.

### Add a skill manually

Use **Skills → Skill Forge → Add a link-only skill**. The server validates and owner-scopes the catalog update. Manual additions are pending, disabled, unverified, link-only, have no credentials, and declare a high-risk `integration:invoke` scope that must be explicitly granted. Accepting an entry is not the same as connecting or executing it. To make it executable, a trusted adapter must already exist and be explicitly bound through the server-side workflow; arbitrary endpoints in catalog data are never fetched or executed.

Catalog writes are optimistic-versioned and stored in `mind_skill_forge_catalog`; changed versions are recorded in `mind_skill_forge_catalog_history`. Harvest results are stored separately in `mind_skill_forge_harvest_state` and `mind_skill_forge_harvest_history`. Catalog metadata can be edited at runtime without a source deployment. Database migrations must be applied for persistence.

## Harvesting

`src/lib/mind/skills/harvester.ts` has fixed source URLs for There's An AI For That, Toolify, TopAI.tools, Futurepedia, FutureTools, Dang.ai, and Aixploria. It accepts common JSON-array/object, CSV, and semantic HTML listing formats, bounds each response and row count, normalizes names and links, assigns Mind OS categories from text rules (not the directory category), deduplicates canonical names, and continues after an individual source failure. Music-related records are excluded. Harvested rows are pending, disabled, link-only, and unverified.

Harvesting runs from `runLocalSchedulePass` only when invoked as `hosted-worker`; a database row lock claims an expiring five-minute lease, so concurrent workers cannot overlap and a crashed worker can be reclaimed after lease expiry. Successful runs schedule the next daily pass; ordinary failures release the lease and schedule a five-minute retry. A lease token prevents an expired worker from overwriting a newer worker's result. It is not called from page-load code. It makes unauthenticated GETs to public listing pages, does not pass provider credentials, does not call paid APIs, and records per-source errors for the Skills screen. Network access and directory formats can change; run logs are evidence of a directory response, not tool health.

**Known verification limit:** directory listings cannot reliably prove that a tool's free tier is still available, its API contract has not changed, or its service is healthy. The harvester flags old `lastVerifiedAt` metadata as stale and preserves source/diff history. Catalog diffs label changes to recorded pricing/free-tier metadata, rate limits, endpoints, and credential names for owner review; a changed listing is not independently verified. It does not make paid test calls or claim an API/free-tier death from a listing alone. Live endpoint verification requires a separate, explicitly authorized, non-paid health check with safe credentials and adapter-specific evidence.

## Categories

1. **Cybersecurity and Security Operations** — monitoring, triage, vulnerability scanning, report drafting, threat intelligence, security browser agents.
2. **Sales and Revenue** — prospect research, lead scoring, outreach drafting, deal pipeline, objection practice, demo preparation.
3. **Video and Image Production** — product shots, ad creative, background removal, photo editing, image-to-video, faceless video, visual QA.
4. **Audio and Speech** — speech-to-text, text-to-speech, live voice, call transcription. Music is excluded.
5. **Browser and Web Automation** — cloud sessions, navigation, form filling, login flows, data extraction, screenshots/evidence.
6. **Research and Verification** — browsing, fact checking, structured extraction, citations, competitive intelligence.
7. **Code and Build** — code editing, GitHub, Vercel, tests, build verification.
8. **Personal Operations** — Notion, email, calendar, file storage, command logging.
9. **Social Media** — TikTok, Instagram, WhatsApp intake, scheduling, lead qualification.
10. **Finance and Trading** — market data, Alpaca, Coinbase, deposits, portfolios.

Directory categories are ignored. Deterministic keyword classification is a starting suggestion; an owner can reassign the primary category and optional secondary categories in the UI. The current harvester does not infer paid/free status or security posture from the directory's label.

## Permission and execution model

1. The API authenticates the owner and checks the authoritative server-side emergency stop.
2. The skill must be accepted and enabled. Every declared permission scope must have an owner-created row in `mind_skill_forge_grants`; toggling Enabled does not create a grant.
3. High- and critical-risk calls require a short-lived (five-minute), single-use owner approval bound to a hash of the exact skill ID and arguments. Approval is stored server-side; client/model confirmation flags are ignored.
4. MCP endpoints call the existing `callRegistryTool` path. Catalog `http` endpoints are not dispatched without an adapter. Link-only entries return unavailable.
5. The only native Skill Forge adapter is the existing managed browser service. It uses `managedBrowserRequest`, which checks the worker, origin allowlist, lease/revision, stored browser state, and emergency stop. A missing worker returns unavailable; it does not simulate a click.
6. The browser adapter currently exposes only actions supported by `managed-browser.ts` (`start`, `recover`, `takeover`, `handback`, `follow`, `scroll`, `stop`, and `frame`). It does not add text entry, login automation, or multi-step form filling. Those actions remain unavailable until a separately reviewed worker contract exists.
7. Each broker event is written to `mind_skill_forge_events` with owner, task ID, event ID, source, timestamp, status, and bounded metadata. EVE's Skills tab reads those persisted events. The event log does not claim the tool's content is correct. Actual managed-browser frames are returned by the existing authenticated browser flow; event metadata records only whether a frame was returned, not a synthetic screenshot.

The current Skill Forge browser adapter can return a real screenshot frame from the existing managed-browser worker when `frame` is requested. It does not persist image bytes in the event table. Session history and screenshot display continue to use the existing browser-control surface.

## Rate/cost and fallback routing

Catalog cost and rate fields are informational and remain `unknown` unless verified from the platform. On an accepted, enabled skill row, **Ask model** sends the owner's prompt through `/api/mind/agent` with that skill ID. The server verifies the owner catalog record, requires a fresh owner-scoped OpenRouter catalogue, resolves the saved preferred model against currently listed `:free` model IDs, and uses the existing provider lifecycle recovery for a disappeared free model. The call is forced into free-only mode, text-only, and runs with built-in, research, local, and connected tool definitions disabled; it fails before dispatch if the catalogue is stale, no listed free model exists, or the preference is non-free. The actual resolved route is returned to the UI. This is only a model response: it does not invoke the external skill, MCP, research, local tools, or browser adapter. Those actions remain a separate brokered operation with their own permission scopes and approvals. No paid model or API call is made by the harvester. A model name or fallback string in catalog data never authorizes a provider call by itself.

## Tests and extension

`src/lib/mind/skills/skills-forge.test.ts` covers seed load/dedup, JSON/CSV/HTML normalization, 20 representative category assignments, catalog diffs, free-model preference and recovery against current catalogue evidence, owner/approval checks, permission-scope denial, honest worker-unavailable behavior, and event emission around a mocked adapter response. A mocked adapter proves broker orchestration only; it is not evidence of a live browser worker or external service.

To add a new executable platform adapter, implement a narrowly typed server-side adapter, validate its permission contract, route it through this broker and existing owner/halt/approval controls, add real and failure-path tests, and bind catalog records only to that adapter. Do not fetch arbitrary catalog URLs, accept model-provided approval claims, store secrets in catalog JSON, or treat tool descriptions as executable instructions.
