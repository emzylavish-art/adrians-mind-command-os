# AMOS-I-20261130-01 — Scheduler admission reliability candidate

Baseline: 4dcebfaab2002c9b7cc04c5c1d9097082620a98b; fleet blob e207111d11cd7f592e8e93c299f351a942e0ffda.
Finding IDs: AMOS-V-002, AMOS-V-004, partial AMOS-V-003 (no duplicate IDs).

Local isolated exact-source fixture: baseline 4/19 pass, candidate 19/19 pass, repeated 190/190. The extracted runDueSchedules body FNV-1a over UTF-16 code units matches tested candidate f426bc5 (6131 characters), baseline d508e0b8. Candidate patch SHA256 4b260dc59be3b5311c5f95ceb11148513c8439693aa0ec97b83715997afbacaa. Synthetic plan/config/storage adapters were used, real scheduleOccurrences, clock functions and unresolved-outcome predicate copied from exact baseline. Full module regressions are added in schedule-admission.test.ts, not represented as executed locally. CI and independent verification required. No live worker, PostgreSQL, device, provider or production acceptance.

Retained 200-run cap intentionally. Full history now preserves enabled flag, cursor and admitted receipts; no implicit deletion. Long-lived history archive and 360+ retained occurrence gate remain open, including durable receipt retention beyond display limits, error status after tickFleet completion, and storage sizing/owner isolation. No schema migration. Rollback by excluding this candidate from integration or reverting the isolated commit, never deleting owner history.

First committed tree disables automatic Vercel Git deployments for this exact branch per https://vercel.com/docs/project-configuration/git-configuration; other branch settings unchanged. Do not manually deploy. Dots own integration. Research ledger: https://app.notion.com/p/4281aa27632381e3a743db45785aef37 .
