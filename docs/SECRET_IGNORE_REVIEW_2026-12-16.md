# Tracked Secrets and Ignore Rules Review — 2026-12-16

## Snapshot and scope

- **Source snapshot:** branch `dashboard/evolution-5h`, commit `24ffe2f67a3b54f9856ce44c78e9ff6a574d96e7`; the remote branch matched before this review.
- **Scope:** current Git-tracked repository files, tracked environment example, environment-loading paths, and `.gitignore` behavior. This review does not scan Git history, ignored/untracked local files, or the content of external submodule repositories.
- **Tracked tree:** 3,270 index paths: 3,246 regular/executable file blobs and 24 submodule gitlink entries. The blob contents were scanned, including 442 binary-like files for provider-signature patterns; submodule contents were not present as tracked blobs in this repository snapshot.
- Credential values were deliberately suppressed from scan output and are not copied into this report.

## Environment example and loading paths

- `.env.example` is tracked and remains an example template. Its four assignments—`XAI_API_KEY`, `MIND_MCP_STDIO_ALLOW`, `SUPABASE_URL`, and `SUPABASE_ANON_KEY`—are all empty; no values were printed.
- `scripts/with-app-env.mjs` reads the ignored `.grok/app-env.json` only for `VITE_`-prefixed build flags. Its inference-key loader reads the configured external secret-file path (defaulting outside this repository) and does not log the key value.
- Existing ignore coverage already included `.env`/`.env.*` with an explicit `.env.example` exception, `*.pem`, `.grok/`, `.vercel/`, `.data/`, `team/state/`, `*.log`, and several build/download paths.

## Current-tree scan findings

A local, redacted Python scan over all 3,246 tracked file blobs checked common private-key markers and provider/JWT token shapes (AWS access IDs, GitHub, Slack, Stripe, Google API, Anthropic, OpenAI-shaped strings, and JWT-like values). It emitted only detector category and file/line—not matched values.

- No AWS, GitHub, Slack, Stripe, Google API, Anthropic, or JWT-like signature was found.
- Five OpenAI-shaped strings occurred only in test files: `src/lib/mind/frontier/cycle12-edge-cases.test.ts`, `src/lib/mind/pairing/adversarial.test.ts`, `src/lib/mind/voice/provider-fallback.test.ts`, `src/lib/mind/voice/speak-action.test.ts`, and `src/lib/mind/xai-adapter.probes.test.ts`. Redacted context review showed test data/assertions for memory edge cases, output sanitization, scripted provider fallback, message sanitization, and provider probes. One is explicitly test-prefixed; the remaining test literals are not verified against any provider and are not represented here as live credentials.
- One private-key PEM marker appeared in `src/lib/mind/pairing/adversarial.test.ts`. It is used by the adversarial redaction fixture; its body is not valid Base64, so it is not a usable PEM key.
- A broad key-name/assignment heuristic produced many expected code/property references and test fixtures; it was treated as low-confidence and not counted as secret findings. No confirmed live credential was identified in the current tracked tree.

These results are not proof that secrets are absent: a current-tree pattern scan cannot establish historical exposure or validate whether a test literal was ever copied from a live account.

## Ignore-rule gaps and correction

Before the change, representative paths showed gaps for `local.env`/`production.env`, `.secrets/`, private `.key`/`.p12`/`.pfx` files, common local credential JSON/SSH files, and local build/test caches such as `.cache/`, `.local/`, `.next/`, `.vite/`, `.turbo/`, `coverage/`, Python virtual environments and Python test/type/lint caches.

`.gitignore` now adds narrowly named credential/certificate files and local credential directories, plus common local cache/test-runtime directories. Existing `.env.example` remains explicitly trackable. A 51-path `git check-ignore --no-index -v` matrix passed: intended local secrets and cache paths are ignored, while root and nested `.env.example` templates resolve to the negating exception and are not ignored. All 3,272 paths in the final staged index (including this review report and its task record) were checked against the updated rules; **zero tracked paths are positively ignored**. No dummy secret files were created. The broad `out/` directory was not ignored because `out/interface-audit.json` is a tracked repository artifact.

## Limitations and response boundary

- The 24 submodule gitlinks point to external repositories whose file contents were not included in this tracked-tree scan.
- Git history, ignored/untracked files, external secret stores, provider dashboards and remote secret-scanning results were not inspected. No credential validation, rotation, deployment, or external account action was attempted.
- If an owner recognizes any test-only token-shaped literal as originating from a real credential, revoke/rotate it through the owning provider and separately assess repository-history exposure; this report does not assume that has happened.
- Ignore rules protect future/untracked local files; they do not remove or untrack already committed files. The post-change check confirmed no currently tracked path is newly hidden.

## Verification and task record

The exact scan/ignore-matrix outcomes, JSON/Markdown/whitespace checks, APEX gate, and commit/push evidence are recorded in [`2026-12-16-p0-secrets-ignore-review.json`](../.apex/records/2026-12-16-p0-secrets-ignore-review.json). The audit was local and read-only apart from the targeted `.gitignore` hardening and backlog/report updates.
