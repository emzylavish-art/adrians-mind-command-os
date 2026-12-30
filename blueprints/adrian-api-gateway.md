# Adrian's API — Free-First Gateway Blueprint

**Version:** 1.0  
**Date:** 2026-12-29  
**Source of truth:** this repo  
**Mirror:** Notion page "Adrian's API — Free-First Gateway Blueprint"

## Goal

One OpenAI-compatible endpoint that aggregates 100+ free providers so agents (Manus, Astra, Grok, OpenCode, Gemini) default to free inference. Hard rules live in router code, not prompts. Paid models only after every free lane is exhausted and logged.

## Lanes (model strings agents must use)

| Lane string | Purpose | Example free models |
|-------------|---------|---------------------|
| `adrian-reasoning` | Deep reasoning / architecture | Nemotron 3 Ultra, GLM 5.3, INTELLECT-4 |
| `adrian-code` | Coding / agents | DeepSeek V4.1 Flash, GPT-OSS 120B, Qwen 3.8 27B |
| `adrian-vision` | Multimodal | Nemotron 3.5 Super VL, Gemma 4 31B |
| `adrian-fast` | Drafting / bulk | Nemotron Lightning, GLM Flash |
| `adrian-uncensored` | Research only (safety controller) | Abliterated routes |

Agents never name providers. The router maps lane → provider list.

## Hard rules (enforced in code path)

1. Default to cheapest free model in the matching lane.
2. Escalate only with logged reason (deep reasoning / vision / security-grade).
3. On 429/500, fail over to next provider in same lane; never surface error.
4. Quota ledger tracks caps; at 80% mark near-exhausted and route around.
5. Uncensored lane is research-only via local safety controller.
6. No secrets in any synced file — env var names only.

See `.agents/skills/adrian-free-model-routing/SKILL.md`.

## Thirty components (implement in this order)

1. Request-path enforcement  
2. Persistent quota ledger (Supabase)  
3. Health probes every 15 min  
4. Catalog rotation (pull Free-LLM JSON)  
5. Circuit breakers  
6. Unified rate-limit currency  
7. Observability with reason codes  
8. Cold-start pre-warming  
9. Agent authentication (scoped tokens)  
10. Local fallback (7B open-weight)  
11. Kill switch  
12. Secret rotation flags  
13. Anomaly detection  
14. Quality scoring  
15. Staging mode (24 h shadow)  
16. Cost attribution per agent  
17. Schema validation  
18. Documentation generator  
19. Prompt sanitization  
20. Graceful degradation tiers  
21. Supervisor restart  
22. Multi-region (Cloudflare edge)  
23. Prompt-injection shield  
24. Response caching  
25. Timezone-aware cap windows  
26. Canary instruction testing  
27. Priority queue  
28. Streaming normalization  
29. Per-agent token quota  
30. Request signing (HMAC)

## Four blueprints

1. **Cloudflare Worker** — single deploy, edge multi-region, env for keys.  
2. **Supabase** — tables: `quota_ledger`, `provider_health`, `request_log`, `catalog_state`, `agent_registry`. RLS on. Service key stays in env.  
3. **This repo** — skills, blueprints, providers JSON, scripts, docs.  
4. **Notion** — dashboard mirror only; GitHub wins on conflict.

## Catalog source

Live feed: https://free-llm.com/catalog.json  
(~101 providers, ~578 models as of 2026-12-30).  
Local stub: `providers/catalog.json` (refresh job pulls the live feed).

## Manus bootstrap (13 phases — do not skip)

1. Scaffold the Worker (OpenAI-compatible `/v1/chat/completions` + `/v1/models`).  
2. Wire Supabase client + the five tables.  
3. Build the ledger (increment on every call).  
4. Circuit breaker + health probe.  
5. Failover within lane.  
6. Orchestrator module (lane select + escalation reason).  
7. Streaming + schema validation.  
8. Agent auth (scoped tokens).  
9. Cache + anomaly detection.  
10. Staging + catalog refresh from free-llm.com.  
11. Kill switch + local fallback.  
12. Digest + Notion mirror sync.  
13. Twenty-task verification suite, then push + mirror.

Each phase ends with a verification gate before the next starts.

## What is already done

- Skill file committed and mandatory.  
- Notion blueprint page live.  
- Chat visual fix (PR #354) merged and live on adrians-mind.vercel.app.  
- This blueprint + providers stub.

## What Manus still owns

Implement the Worker + Supabase schema + the 13 phases of code.  
Do not invent new lanes or paid defaults.  
Do not put keys in repo files.
