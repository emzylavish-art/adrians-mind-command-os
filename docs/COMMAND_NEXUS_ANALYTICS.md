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
