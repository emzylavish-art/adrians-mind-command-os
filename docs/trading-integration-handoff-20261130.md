# Adrian Trading integration handoff — 30 November 2026

## Release constraint
Do not deploy or merge independently. Owner explicitly requested no competing production releases. Canonical alias adrians-mind.vercel.app was rechecked and still resolves to dpl_9Axy3JU4BDaJeuTk9zn47RZbqzcG, main commit 14d940cc11104df0c4c8c4d7b37584dfb64197b6. Its compiled TradingWorkspace is immutable for this deployment; the only existing dynamic portion is the old sandboxed public snapshot. This does not support full native UI or tool routing updates. No production deployment, promotion, main merge, alias change, financial command, secret/config mutation, or Cloudflare worker publish was performed. No Cloudflare deployment control or authenticated browser was available. The local runtime could not resolve github.com to obtain a full checkout.

## Integration bases
- Adrian repo: emzylavish-art/adrians-mind-command-os; base 14d940cc11104df0c4c8c4d7b37584dfb64197b6; implementation branch fix/trading-native-desk-20261130, code/test head before this document 28ebe1a24c87fb2dbadab4bdc035cf32abd3f66c.
- Fleet repo: emzylavish-art/ai-trading-fleet; base ec1ad8b8f81adf57927fe31418c7a53cb30cc6d2; same branch, head 9218ab1080bfaa36eeaad652e6349039f413bf86.
- Both branches were ahead of main with no behind commits at last comparison. Recheck before integration; preserve changes from all concurrent agents.

## Implemented branch scope
- Native seven-category Trading workspace: Overview, Markets & research, Operations, AI fleet, Risk & protection, Accounts & capital, System. All 16 authenticated private-desk destinations preserved and indexed in expandable directory. Existing shell theme respected, responsive grids, original vector mark, existing fleet role portraits reused. No newly generated raster artwork.
- Record-based equity line, positions, votes, metrics, forecasts, risk, transactions, audit and worker snapshots. No synthetic prices or balances. Unknown vs empty distinguished. Configured markets marked as configuration, not live market feeds.
- Fleet GET /api/adrian-overview checks its own authenticated book and returns a bounded allowlisted projection; GET /adrian-overview presents consent. Version v2, exact canonical opener origin, nonce and popup source validation; no raw email, auth credentials, bridge secret, wallet access or write endpoints are sent. Member books exclude owner datasets; absent account does not invent a starting balance.
- Read-only browser memory shared by Trading and EVE, scoped to current Adrian owner, expires after 10 minutes, cleared on owner/emergency state changes, auth event, pagehide or manual clear. Not persisted in storage; explicitly requested answers may remain in normal chat/build history. Separate desk session remains authoritative. Clearing a snapshot is not private desk sign-out.
- EVE shared operator path handles explicit Trading commands and bounded relevant questions in Chat, Build, Speak and Intelligence. It returns deterministic source/role/timestamp/freshness receipts, not unrestricted model tool access or automated financial execution. General education and mutation requests are not treated as Trading reads. Build can retrieve static architecture through the same interface.
- Bridge includes actual cash from the equity endpoint if available, bounded metadata from forecast events, and null for failed/unknown reads instead of invented empty datasets.
- Existing live execution lock, doorman localhost boundary, existing private account separation, risk and authenticated paper controls retained.

## Evidence
- 12 fixture checks passed using committed worker JS (blob 1a780211243909e35eb6a3389d526fc0cbdf7de4) with synthetic HTTP/KV/Supabase fixtures: consent route and headers, no request before consent, 401 without session, owner projection, secret stripping, member isolation, missing account, malformed session, no POST overview route, locked paper state and unavailable rows.
- 16 fixture checks passed against committed TypeScript function bodies (blob 2d19e2123b4e4efac06be9454d764a877216b5c0), evaluated with explicit type annotations removed: v2 validation, nonce, role and live-lock checks, missing/zero/false values, member restrictions, account scope, TTL, clear, halt, data receipts and natural-language read classification. This is not a TypeScript compile.
- Committed unit regressions in both repos, bridge pytest and seven-screen browser regression. Full dependency install, compile, full suites, screenshot comparison, mobile/browser authentication, canonical popup roundtrip and actual runtime health are NOT verified. No actual owner account was read or signed out.

## Open inventory / explicit limitations
- Existing Cloudflare desk supplies 16 pages and authenticated controls; those controls remain in the separate desk, not native write controls in Adrian.
- Forecasts and risk values require updated bridge and live fleet snapshots. Public quotes/watchlists/news, unsupported forex, strategy management, full analytics and native agent management are not claimed implemented. Actual bot roster, paper gate, 14-day history, key scope, offsite backup, 72-hour soak, and VPS uptime require real evidence. Do not unlock real trading.
- Account access is separate sign-in/signup/recovery/sign-out access via desk; no SSO, automatic session revocation across origins, or verified provider OAuth. Private sign-out elsewhere cannot retroactively revoke a one-time copy; the UI labels expiration and offers clear.
- Model-driven automatic trading tool selection beyond explicit operator reads not implemented. Do not treat the registered capability as live verified.
- No newly generated image set, actual mobile device captures, end-to-end build or UI verification in this session.

## Consolidated integration order
1. Compare both current main heads and integrate only Trading diffs; review command-app one-line mount and EVE changes against other agents' edits. Do not use force-push or replace unrelated files.
2. Run Fleet: node --test deploy/control-desk/adrian-overview.test.mjs; pytest tests/test_adrian_bridge.py and relevant existing fleet tests. Run Adrian: npm run typecheck, npm test, npm run build, and targeted visual transition fixture. Verify old private desk handles null datasets. Run accessibility checks and desktop/mobile layout captures.
3. Independently verify worker v2 and bridge in a controlled environment. Confirm no account secrets, cross-account data, or financial actions; check auth and revocation and stale/offline behavior. Existing production worker may still be v1/older, so do not claim compatibility until deployed and tested.
4. After owner approves the coordinated release, publish the compatible Fleet worker/bridge and include Adrian changes in ONE consolidated website deployment. Verify canonical alias and live commit plus authentic popup and Chat/Build/Speak receipts. Avoid separate deployments by other agents.
5. Future no-shell-rebuild updates can use a versioned, schema-validated data/UI configuration contract with a fixed host renderer, reviewed allowlists, authentication and rollback. The current compiled shell does not contain that contract. Adding it requires an authorized coordinated build; do not inject untrusted external JS into production.

Status: substantial isolated implementation; verification incomplete; NOT production-ready or live.
