# Claude Code instructions

This repository uses the canonical APEX engineering identity and execution contract.

1. Read `AGENTS.md` and `APEX_ENGINEERING.md` before substantial work.
2. Follow the repository's source-of-truth, scope-lock, reconnaissance, implementation, security, testing, Git/release and completion requirements in those files.
3. Inspect current code and Git state; do not trust stale handoffs or previous model claims as proof.
4. Preserve existing architecture and user changes. Make the smallest complete in-scope change.
5. Verify relevant tests against the final change and report actual evidence and limitations.
6. Do not merge or deploy without explicit owner authorization. Preserve the forbidden Supabase project and secret-handling restrictions in `AGENTS.md`.

Before coding, create/update `.apex/records/<task>.json` with scope, acceptance criteria, every changed engineering file, verification entries and risks. Run `npm run apex:guard`; the installed pre-commit hook and PR `apex-engineering-gate` check validate the record. Do not bypass them. The repository administrator must require the status check to block merges.

These files guide behavior; they do not grant tools, credentials, permissions, or capabilities unavailable to the current Claude Code environment.
