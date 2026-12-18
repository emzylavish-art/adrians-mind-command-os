# Twenty visual passes — status, 17 December 2026

Companion to `VISUAL_PASSES_2026-11-11.md`. That document walked every page
once and listed twenty weaknesses. This one records what the arena branch
(`1900399` → `ef41031`) has since fixed and verified, what remains, and how
each claim was checked. "Verified" means a gate or a probe asserted it, not
that someone remembered liking it.

## Method

- Automated audit (`npm run visual:audit`): 240 states per run, axe serious +
  critical, small targets, document overflow. Blocking counts across runs:
  224 → 86 → 35 → 32; every non-dashboard finding of run 4 was fixed or
  attributed.
- Click-flow probes: URL `?section=` does not switch views; probes click the
  aside buttons, wait for `#mind-workspace[data-view]`, then assert.
- Theme checks use a fresh context per theme (the init script re-seeds
  `amcos.theme.v1` on every navigation).
- Screenshots are read back as pixels (pngjs / ImageMagick). The file viewer
  in this workspace intermittently returns the previous image — do not trust
  a full-image read without a pixel or DOM cross-check.

## Fixed and verified

| Pass | Claim on 11 Nov | Now |
| --- | --- | --- |
| 3. Empty states | Empty line inside the poster frame looks unfinished | `.page-shell .empty-state img` no longer squeezes the 4:3 artwork into a 48px square (`object-fit: fill` → 72×54 contain, soft accent shadow); the well gets the same faint radial glow as the base empty state; Library's bare "No files yet." carries a helper line. axe serious [] on Library / Projects / Research / Scheduled, both themes (`ef41031`). |
| 4. Button language | Setup repeats a sentence instead of opening a field | Local fix already shipped: paste form opens, each plugin has an Add button (pre-branch). |
| 5. Truncation | Sidebar labels cut at EVE / Intelligence / Scheduled; model chip cuts the id | Sidebar labels no longer truncate at 1440 / 1100 / 900 (probe: `scrollWidth <= clientWidth` for every aside control). Model chip still truncates — open. |
| 6. Contrast | Status pills and body text share one muted color | Light-theme surfaces fixed in `7f740dd` (research 26 → 0 serious, explore/personas/memory axe clear). Status pill differentiation on Connected: partially addressed via summary chips; per-service colored states — open. |
| 9. Status honesty | No green edge or single word separates live states | Summary chips (`0 Connected`, `0 Configured · unverified`, `14 Needs setup`) carry counts; per-service edge color — open. |
| 10. Error copy | `forbidden_cross_site`, raw server paths, repeated Notion line | Label map ships ("Blocked a cross-site request", "Notion search failed"); Build no longer prints the path (pre-branch/local fix). |
| 12. Icons | Connected / Tools / Skills / Scheduled / Settings / Help share one mark | Every destination in the shortcut pool has a unique lucide mark — 22 entries, 22 unique icons; More panel renders 9/9 distinct (`2b2c812`). |
| 14. Sidebar | Account row collides with New on short viewports | At 1440×620 the aside does not overflow (`scrollHeight == clientHeight`), New chat fully in view. Account pinning: partially addressed — storage line still under the account. |
| —. First screen / onboarding | Guide image pinned at 72×52 on narrow cards; focus stolen on mount | `liftGuide` removed; `.login-guide` CSS keeps the image full-width × 112 at 1440 and after a 1440→500 resize; FirstSteps is aria-live, auto-advances, shows a 4-segment progress, and returns focus to the home command on dismiss (`8ff62b1`). |
| —. Auth surfaces | Frost texture tiles a panel picture across the narrow auth column | Card, guide, and notice no longer carry `frost-card-texture.jpg` on auth pages; dark login pixel-verified clean, light+dark axe serious [] on /login /unauthorized /404 (`8ff62b1`). |
| —. Shared chat | Public reader did not exist | `/shared-chat` rebuilt as a read-only conversation reader with 6 link-contract tests (`1900399`). |

## Open, attributed elsewhere (Account 2 — Command Nexus / 3D)

These are the entire remaining blocking count of audit run 4 (32):

- Dashboard + Public dashboard small targets (122 summed): nexus state controls below 40px.
- `.nexus-state-bar` aria (8 + 8).
- 3D `Reset camera` / `Automatic rotation` label-content mismatch (16).
- Dashboard color contrast (7): `.nexus-scene-message`, `.nexus-tag`.

Until those land, `releaseEligible` stays false by policy. They are not
regressions of this branch; run 4 attributed all of them to the dashboard
surfaces owned by Account 2.

## Open, small, this account

- Model chip truncates the model id (pass 13/5).
- Header search sits in a second row (pass 13) — deliberate two-row layout,
  revisit only with a header redesign.
- Per-service status edge color on Connected (pass 9).
- Storage line under the account row (pass 14).
- Loading is a sentence, not a skeleton, on a few views (pass 15) — chat and
  projects already use skeletons; 3D/EVE remain (Account 2 / media).

## Not stale after re-probe

The 11 Nov claims below were re-probed on 17 Dec and no longer reproduce;
do not re-open them: sidebar label truncation, short-viewport account
collision, duplicate nav icons, empty-state illustration ratio, auth frost
ghosts, light-theme contrast on Explore/Research/Personas/Memory.

## Audit #5 (2026-12-17, run visual-audit-5-c52caea4) — triaged

- 240 states, 0 failures, 32 blocking, releaseEligible false — all 32 are Account 2 (smallTargets 122 = dashboard/nexus/3d, aria-prohibited 16, color-contrast 4, label-content-name-mismatch 8). Trail: 224 → 86 → 35 → 32 → 32.
- blockedRequests 328 all cross-origin sandbox blocks (fonts.googleapis.com, fleet-control.workers.dev) — environment, not product.

## Cycle log (post-audit-5, commits b8e685f + c4dc2a1)

- **MCP saved-list 500** (bug hunt): GET /api/mind/mcp/servers?view=saved threw NO_DB → mcpPublicException → 500 on every install without DATABASE_URL. Fixed: honest empty list when db is null; health keeps 503, writes keep throwing. Test mcp-saved-no-db.test.ts (3 cases, vm-transpile harness). Verified: curl 500→200, browser Plugins 0 bad responses.
- **Surface-switch mid-glyph cut at ≤430px**: 84px cap + mark + ▾ clipped 'Connected'. Mark/caret now drop inside the cap; title span ellipsizes. Verified live 375px.
- **ModelTierChip**: truncating span carries title={label} (label like 'Auto→Fast · grok-4.20-0309-non-reasoning' exceeds 14rem); button keeps title={reasonText}. Source-contract test added.
- **Cleared as non-defects**: 'Build model' input 'collapse' = closed-<details> measurement artifact (row wraps fine at 320px, input 160px); min-w-40 emits no min-width in this Tailwind (both provider inputs compute 0px); mobile nav 'not-in-aside' = hidden a11y tree (drawer flow required); tablet 768px overflow sweep clean.
