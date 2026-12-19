# Adrian Original 34 Requirements — supplied excerpt baseline

> **Source note:** This file records decisions explicitly present in the user's supplied architecture and Skill Forge prompt. The Notion workspace itself was not consulted for this file. This is not represented as a verbatim export of the complete Notion blueprint; reconcile it against the source blueprint when it is available.

## Architecture and authority

1. Adrian Core is the shared intelligence layer.
2. EVE is the primary digital-human operator interface.
3. The website is the owner's control room.
4. The capability/tool broker covers model tools, MCP, browser, files, code execution, integrations, and specialist skills.
5. Agent orchestration has one source of truth for lifecycle, delegation, dependencies, schedules, retries, cancellation, and budgets.
6. Persistent execution uses supervised workers, durable queues, schedulers, browser sessions, and isolated execution environments.
7. Every activity maps to a real event with task ID, event ID, source, timestamp, and status.
8. Never fabricate typing, browser activity, progress, tool use, screenshots, or success.
9. The owner retains the highest authority.
10. No character, personality, or model can change permissions, approval requirements, safety boundaries, or owner controls.
11. Emergency stop is owner-only and enforced server-side.

## Skill registry and harvesting

12. Skills are validated catalog data rather than one-off hard-coded prompts.
13. Every skill has a stable ID, name, category, subcategory, and owner-readable description.
14. Every skill records its source platform and a link, API, MCP, or trusted native-adapter binding.
15. Catalogs record required credential names, permission scopes, risk, cost, rate limits, health, verification time, and fallback chain.
16. Secret values never live in catalog records.
17. Catalog records can be updated at runtime through an authenticated owner interface without a code deployment.
18. Harvesting reads the named public directories and continues when an individual source is unavailable.
19. Harvested entries are deduplicated and normalized independently of directory category labels.
20. Harvesting does not spend paid API credits.
21. Harvested catalog versions are timestamped and diffable; stale or changed metadata is surfaced without implying live API health.

## Owner categories and routing

22. The primary taxonomy is Cybersecurity and Security Operations.
23. The primary taxonomy is Sales and Revenue.
24. The primary taxonomy is Video and Image Production.
25. The primary taxonomy is Audio and Speech; music capabilities are excluded.
26. The primary taxonomy is Browser and Web Automation.
27. The primary taxonomy is Research and Verification.
28. The primary taxonomy is Code and Build.
29. The primary taxonomy is Personal Operations.
30. The primary taxonomy is Social Media.
31. The primary taxonomy is Finance and Trading.
32. Each tool has one primary category and may have secondary categories; the owner can reassign it.
33. Routing data selects category and skill before a model route; fallback to a recovered free model must not authorize spend or tool access by itself.

## Execution, interface, and delivery

34. Skill execution goes through authenticated, server-side permission and approval checks, real workers and actual event/evidence results; absent adapters/workers return honest unavailable states. The interface provides searchable categories, health/review status, enable controls, a harvested-tools inbox, and EVE visibility. Changes are additive, tested, documented, feature-branch-only, and delivered as a draft PR; production deployment and merge remain owner-controlled.
