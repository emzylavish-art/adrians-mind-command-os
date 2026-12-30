# Manus Bootstrap — Adrian's API (minimal remaining work)

Copy-paste this into Manus. Everything structural is already in the repo and Notion.

## Already finished (do not redo)

- `.agents/skills/adrian-free-model-routing/SKILL.md` v1.0 on main
- Notion blueprint page (full 12 sections + 30 components)
- `blueprints/adrian-api-gateway.md`
- `providers/catalog.json` (stub + live feed pointers)
- Chat visual fix PR #354 merged; live site shows clean greeting / no overlap

## Your job (13 phases, sequential gates)

**Phase 1 — Scaffold Worker**  
Cloudflare Worker, OpenAI-compatible:
- `POST /v1/chat/completions`
- `GET /v1/models` (return the five `adrian-*` lane strings)
- Env: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, per-provider keys as `PROVIDER_*` only

**Phase 2 — Supabase**  
Create tables with RLS:
- `quota_ledger` (provider, account_id, date, tokens, requests, cap_type, reset_at)
- `provider_health` (provider, last_ok, consecutive_failures, cooldown_until)
- `request_log` (ts, agent, lane, provider, tokens, reason_code, escalation_reason)
- `catalog_state` (fetched_at, provider_count, model_count, sha)
- `agent_registry` (agent_id, scoped_token_hash, daily_quota, revoked)

**Phase 3 — Ledger**  
Every successful call increments ledger. At 80% of known cap, mark near-exhausted.

**Phase 4 — Circuit + health**  
Probe every 15 min. 3 failures → cooldown. Re-enable only after successful probe.

**Phase 5 — Failover**  
Same-lane next provider on 429/5xx. Never return the upstream error to the agent.

**Phase 6 — Orchestrator**  
Classify task → choose lane → log escalation reason if not default. Use only the five lane strings.

**Phase 7 — Streaming + validation**  
Normalize SSE. Reject malformed responses and retry next provider.

**Phase 8 — Agent auth**  
Scoped tokens per agent (Manus, Astra, Grok, OpenCode, Gemini). Revocable.

**Phase 9 — Cache + anomaly**  
Semantic cache with task-type TTL. 3× normal burn → throttle + flag.

**Phase 10 — Staging + catalog**  
Pull https://free-llm.com/catalog.json on schedule. New providers shadow 24 h before promotion. Update `providers/catalog.json` and `catalog_state`.

**Phase 11 — Kill switch + local fallback**  
One flag: all traffic to safe local 7B or halt. Replay in-flight from queue on restart.

**Phase 12 — Digest + Notion**  
Daily digest of routing decisions. Mirror status to Notion (read-only dashboard).

**Phase 13 — Twenty-task verification**  
Run the verification suite (lane selection, failover, 80% routing, kill switch, no secrets in logs). Push branch, open PR, mirror summary to Notion.

## Constraints

- $0 where possible (Cloudflare free tier + free providers).
- No secrets in git, Notion, or Drive.
- Scope: Adrian's API only. Do not touch Chat UI or other PRs.
- Uncensored lane stays behind the safety controller; default off.

## Verification gate example

After each phase: log one line `phase=N status=pass|fail reason=...` and stop on fail.

When Phase 13 passes, reply with the Worker URL, the five lane model IDs returned by `/v1/models`, and the Supabase table list.
