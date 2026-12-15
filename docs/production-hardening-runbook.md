# Adrian's Mind OS — Production Hardening & Roadmap Execution Runbook

Last updated: `2026-12-15` · Branch: `arena/53159b74-adrians-mind-command-os`

This runbook records **exact remaining external/manual operations** that cannot be executed from a sandbox without production DB credentials, GitHub Security API permissions, or live third-party OAuth tokens — alongside the **verified live engineering work already completed in PR #129 and this wave**.

---

## 1. Production SQL Migrations & RLS Verification (Operator Required)

The following additive migrations exist in `migrations/` and pass CI `migration-rehearsal`, but must be applied in production and checked for Row-Level Security policies:

1. `migrations/0037_hosted_worker_heartbeat.sql`
2. `migrations/0042_router_classifications.sql` *(unlocks live Conformal/ACI calibration & drift alerts over real traffic)*
3. `migrations/0043_frontier_intelligence_index.sql` *(unlocks persistent graph edges, owner signal feedback & golden eval runs)*

### Apply Command (run with production `DATABASE_URL`)
```bash
npm run db:migrate
```

### Mandatory RLS Check
Both `0042_router_classifications.sql` and `0043_frontier_intelligence_index.sql` call `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` without `CREATE POLICY` statements.
- **If your app connects via the database owner / service role** (bypassing RLS), writes succeed automatically while blocking anonymous PostgREST/Supabase roles.
- **If your app connects via a restricted runtime role**, apply owner-scoped policies (adjust `current_setting('app.owner_id', true)` or `auth.uid()::text` to match your DB auth convention):
```sql
CREATE POLICY router_classifications_owner_rw ON router_classifications
  FOR ALL USING (owner_id = current_setting('app.owner_id', true))
  WITH CHECK (owner_id = current_setting('app.owner_id', true));

CREATE POLICY frontier_graph_edges_owner_rw ON frontier_graph_edges
  FOR ALL USING (owner_id = current_setting('app.owner_id', true))
  WITH CHECK (owner_id = current_setting('app.owner_id', true));

CREATE POLICY frontier_signal_feedback_owner_rw ON frontier_signal_feedback
  FOR ALL USING (owner_id = current_setting('app.owner_id', true))
  WITH CHECK (owner_id = current_setting('app.owner_id', true));

CREATE POLICY frontier_eval_runs_owner_rw ON frontier_eval_runs
  FOR ALL USING (owner_id = current_setting('app.owner_id', true))
  WITH CHECK (owner_id = current_setting('app.owner_id', true));
```

### Post-Apply Smoke SQL
```sql
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('router_classifications', 'frontier_graph_edges', 'frontier_signal_feedback', 'frontier_eval_runs');
```

---

## 2. Dependabot Security Triage (52 Alerts on Default Branch)

GitHub's push banner reported **52 open vulnerabilities** (`1 critical`, `15 high`, `26 moderate`, `10 low`) on `main`. The sandbox GitHub integration returns `HTTP 403` on `/dependabot/alerts`, so triage directly at:
`https://github.com/emzylavish-art/adrians-mind-command-os/security/dependabot`

Recommended single-PR triage workflow:
1. Export or filter by **Critical (1)** and **High (15)** first.
2. Check whether the vulnerable package is runtime-bundled (server/client) vs dev/test-only (`eslint`, `playwright`, `vitest`).
3. Update in one lockfile-aware commit, then verify `npm run typecheck && npm run build && npm test`.

---

## 3. Live External Integration Verification Matrix

| Surface | Code Path | Current Evidence Status | Next Live Check |
| --- | --- | --- | --- |
| LTL₃ Procedural Shield | `src/lib/mind/frontier/live-runtime.ts` → `agent-connected-tools.server.ts` | **Wired live in shadow mode** (`MIND_LTL3_ENFORCE=1` enables blocking) | Review shadow logs on 1 week of real sessions, then set `MIND_LTL3_ENFORCE=1` |
| Immune DCA + Beta Trust | `src/lib/mind/frontier/live-runtime.ts` → `agent-connected-tools.server.ts` | **Wired live on server-verified receipts** (spoofed payload safe signals rejected) | Persist snapshots in Postgres when multi-replica deployment is enabled |
| Active Inference + ACI Router | `routeTierWithEpistemicSpine()` | **Ready & unit-tested** (`three-tier-router.ts` preserved intact) | Feed real `0042_router_classifications` residual stream once applied |
| MDL Memory & Skill Guards | `guardMemoryCompaction()`, `guardSkillPromotion()` | **Ready & unit-tested** | Gate automated skill/memory compaction jobs once scheduled |
| Sandboxed Causal Replay | `NexusCausalDrawer` on `/dashboard` + `diagnoseRunWithCausalReplay()` | **Live UI on `/dashboard`** (explicitly labeled synthetic benchmark traces) | Feed recorded mockable failed-run traces; keep unsandboxed side effects blocked |
| Notion / Gmail / GitHub / Slack OAuth | `src/lib/mind/custom-connection.ts`, `agent-connected-tools.server.ts` | Needs owner OAuth tokens | Record timestamped round-trip receipt per connector |
| Managed Browser Worker | `scripts/managed-browser/server.mjs` | Needs worker deployment env | Confirm heartbeat via `0037_hosted_worker_heartbeat.sql` |
| Hosted Build Worker (`adrian-pc`) | `src/lib/mind/adrian-pc.server.ts` | Needs local PC bridge pairing | Verify pairing + health receipt |
| Voice / Live Call | `voice/call.server.ts`, `speak-stage.tsx` | Needs live mic/provider check | Measure round-trip barge-in latency on mobile Safari & desktop Chrome |
| Proactive Morning Briefing | `scripts/schedule-worker.mjs` | Needs running worker + notification sink | Wire daily digest schedule once `0037` is live |

---

## 4. `command-app.tsx` Safe Decomposition Slice Map

`src/components/mind/command-app.tsx` is **10,150 lines** (pinned by `scripts/frontend-architecture-baseline.json`). Do **not** rewrite it in one unverified sweep. Extract one isolated slice per PR with full Playwright layout verification:

1. **Slice 1:** `useMediaAndArtifactController` (generated images, audio/artifact preview modals, download helpers).
2. **Slice 2:** `useSettingsAndPreferencesController` (theme, density, accessibility, retention/export triggers).
3. **Slice 3:** `useVoiceAndDictationController` (dictation pill, live call state, TalkingHead avatar lifecycle).
4. **Slice 4:** `useFleetAndConnectionController` (agents, MCP/OAuth status polling, Paperclip trigger).
5. **Slice 5:** `useConversationController` (chat streaming, turn receipts, checkpoints, lazy-loaded modals).

Target: reduce `routes-*.js` initial client chunk from `~1.46 MB` (`414 kB` gz) toward `<500 kB` via route-level `React.lazy()` splits on `build-workspace`, `three`, `talkinghead`, and `js-sdk`.

---

## 5. Legacy File Retention Notice

`src/components/mind/dashboard-3d/universe-scene.tsx` (1,292 lines) and `dashboard-app.tsx` (617 lines) are **still referenced** by:
- `src/components/mind/dashboard-3d/c2-dashboard-recovery.test.ts`
- `src/components/mind/dashboard-3d/materials/texture-rebind.test.ts`
- `src/components/mind/dashboard-3d/mobile-structure-wired.test.ts`

Do not delete them until those tests are deliberately migrated to `CommandNexus` / `NexusCanvas` or retired.
