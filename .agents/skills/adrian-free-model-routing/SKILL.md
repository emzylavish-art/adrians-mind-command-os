# Adrian Free Model Routing

**Version:** 1.0
**Status:** MANDATORY — load before every model call

## Description

Use this skill before every model call. It enforces free-first routing through Adrian's API. Paid inference is forbidden unless every free lane is exhausted for the day and the exhaustion is logged. Action verbs this skill matches: before calling any model, before sending any completion request, before invoking any inference endpoint.

## Hard Rules

1. **Default to the cheapest free model in the lane matching the task.** Never call a paid model as a first choice.
2. **Escalate to a higher lane only when the task explicitly requires deep reasoning, vision analysis, or security-grade judgment,** and write the reason for every escalation into the log.
3. **When any provider returns a 429 or 500 error, switch to the next provider in the same lane before retrying.** Never surface the error to the caller.
4. **Track each provider's daily cap in a quota ledger.** When any provider reaches 80% of its cap, mark it near-exhausted and route around it silently.
5. **The abliterated and uncensored lane is research-only** and every call in that lane passes through the local safety controller documented in the MindOS companion page, section fourteen. No exception.
6. **Never write an API key, a base URL, or a provider name containing credentials into any file that syncs to Notion, GitHub, or any shared surface.** Reference secrets by environment variable name only.

## Staleness Check

If the version on disk is newer than the version in memory, reload before the next call. This prevents silent drift across a fleet of agents.

## Lane Model Strings

- `adrian-reasoning` — Nemotron 3 Ultra, GLM 5.3, INTELLECT-4
- `adrian-code` — DeepSeek V4.1 Flash, GPT-OSS 120B, Qwen 3.8 27B
- `adrian-vision` — Nemotron 3.5 Super VL, Gemma 4 31B
- `adrian-fast` — Nemotron Lightning, GLM Flash
- `adrian-uncensored` — Abliterated routes via safety controller

## Logging Mandate

Every rule that fires writes one line: timestamp, agent name, lane selected, provider used, escalation reason if any, cap status.

## Secrets Policy

Keys live in environment variables only. The canonical copy of this file is the GitHub repo. Notion is the dashboard mirror. If they disagree, GitHub wins.
