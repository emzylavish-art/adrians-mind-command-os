# Research archive API-role privilege hardening — 2026-12-14

## Scope

The changes recorded here apply only to the separate Supabase **Adrian Mind OS Research** project (`lbihuejheootbhitjhvf`), not the Adrian Mind OS application/production database.

Affected tables:

- `public.research_runs`
- `public.research_findings`
- `public.research_artifacts`
- `public.implementation_tasks`

## Evidence and interpretation

The archive has RLS enabled on all four tables and no RLS policies. That is deny-by-default for ordinary client row access. The research archive's latest evidence also records a direct privilege re-check showing no `TRUNCATE` privilege for `anon` or `authenticated`; the earlier TRUNCATE concern is classified as a resolved false positive, not a confirmed exploitable vulnerability.

The migrations below establish and retain a stricter table-ACL boundary. They do not prove that an exploit existed, and they do not replace a full review of role inheritance, exposed schemas, RPCs, or external SQL execution paths.

## Applied migrations

### 1. Explicitly revoke TRUNCATE from API roles

- Migration: `20261214125630_revoke_archive_truncate_from_api_roles`

```sql
REVOKE TRUNCATE ON TABLE
  public.research_runs,
  public.research_findings,
  public.research_artifacts,
  public.implementation_tasks
FROM anon, authenticated;
```

This is an idempotent least-privilege assertion. The later research evidence records that this privilege was already absent in a direct re-check; this migration should not be interpreted as proof that a live TRUNCATE grant was exploitable or even present immediately beforehand.

### 2. Remove remaining table-level API-role grants

- Migration: `20261214125845_revoke_archive_api_role_table_privileges`

```sql
REVOKE ALL PRIVILEGES ON TABLE
  public.research_runs,
  public.research_findings,
  public.research_artifacts,
  public.implementation_tasks
FROM anon, authenticated;
```

This removes the remaining table-level SELECT/INSERT/UPDATE/DELETE/REFERENCES/TRIGGER privileges from the two API roles. No client-facing RLS policies exist; the archive remains operated through its trusted service role.

## Verification

Post-migration query against `information_schema.role_table_grants` confirmed:

- Zero table-level grants for `anon` and `authenticated` across all four tables.
- Sixteen service-role CRUD grants remain (SELECT/INSERT/UPDATE/DELETE on each of the four tables).
- Supabase migration history contains the original archive-table migration and both hardening migrations.

## Deliberate non-changes

- No RLS policies were added. Any future client-facing access needs a separately reviewed use case, explicit grants, narrowly scoped policies, and positive/negative access tests.
- No service-role privileges were revoked; the trusted archive writer retains its required access.
- No production application database, application code, credentials, deployment, or live provider was changed.
- No exploitability claim is made. Role inheritance, all exposed schemas/functions, and external SQL execution paths were not exhaustively audited.
