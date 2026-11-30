# Command Nexus analytical engine — metric source contract

Supplementary blueprint: https://app.notion.com/p/4281aa27632381a98d3fe21c6d6ad6df

The 18 existing spatial worlds remain the primary navigation surface. The ten analytical categories are a registry, not physical axes or a composite health score. Source projection stays owner-authorized by the existing health endpoint and private connector reads; the analytical query runs over that bounded, redacted snapshot. No additional provider requests or database polling are required.

## Metric sources and bounds
- **D1 Intelligence:** recorded receipt-stage provider/model attribution, requested versus reported labels, explicit helper attribution. A model mismatch alone is not evidence of a fallback cause.
- **D2 Performance:** valid terminal external-operation duration (nearest rank p50; p95 requires at least 20 samples), queued age; TTFT unsupported.
- **D3 Reliability:** deduplicated latest external operation per loaded run; known terminal denominator excludes not-sent/pending/unknown. No uptime claim.
- **D4 Time:** recorded timestamps, bounded chronology and selected window; dashboard read age is not source observation age.
- **D5 Execution:** saved run and schedule states, explicit receipt progress, missed review. Snapshot counts are independent of time filter.
- **D6 Knowledge:** loaded owner-authorized metadata and granted Notion pages; synchronization lag not instrumented.
- **D7 Connectivity:** registry configurations and typed recorded relationships, not inferred live links.
- **D8 Security:** authoritative account halt, recorded dispatch policy and not-sent receipts; commands remain in existing reviewed inspector.
- **D9 Economics:** validated input/output counts; receipt-stage deduplication; actual USD amounts only with provider/invoice/verified-free basis, separate from reserved amounts.
- **D10 Resources:** device heartbeat evidence (60-second threshold); capacity not instrumented.

Every metric carries source, version, unit, definition, aggregation, window, observed/partial/unmeasured/unsupported/unavailable/stale status, evidence references and sample count. Explicit missing denominators remain null. Loaded populations are bounded by the existing source limits; a complete history or service-wide SLO cannot be inferred. Conflicting duplicate external operations are excluded. History and comparisons are read-only. Dependency tracing follows explicit record IDs, has depth/node bounds, and does not infer causality.

## Integration limits
No migration beyond existing 0036_nexus_events.sql, no production action or new paid service. Actual voice device metrics, live trading/social telemetry, provider latency outside retained external-operation receipts, capacity, continuous uptime, indexing lag, complete historical query/pagination and signed-in physical-device performance require owning source integrations or additional instrumentation. Do not fabricate these values. The visual reference is a target, not proof of a deployed interface.

## Cross-dimensional interaction
The spatial side panel links directly to all ten domains. Analytics is a mode of the same dashboard, not another route. The current world and owner context are retained. Entity filters constrain the spatial map/directory and analytics; global search still reaches authorized retained records. Event-time filters affect recorded events, not current-state snapshot counts. Comparisons apply identical definitions/units and filters to selected worlds or entities. The optional matrix exposes up to twelve selected measurements and a bounded set of scopes; its two-feature scatter uses raw axes, omits null observations and retains the exact-value table.

## Additional deterministic investigation rules
- Unknown external outcome: review rather than retry.
- Repeated recorded failures: at least three, same recorded provider, selected window capped at 24 hours.
- Latency candidate: latest same-provider valid duration at least one second and greater than twice the median of at least twenty earlier retained durations in the last 24 hours. Different workloads may explain the difference.
- Saved task prerequisite unavailable while linked task requires review: recorded association only.
These rules do not independently diagnose causes or execute recovery. Each finding identifies its supporting record IDs and the rule/version.

## Security and scale
Aggregate health excludes temporary/deleted-chat-derived runs using the same privacy boundary as the graph. Structured receipt projections exclude raw messages, memory bodies, request IDs, prompts, secrets and tool results. The durable usage projection requires a readable privacy-exclusion snapshot. Registry extension and 5,000-row bounds are covered by unit tests; the actual dashboard loads the existing much smaller bounded source inventory. UI comparisons run against existing in-memory owner-scoped records, not a full historical warehouse.
