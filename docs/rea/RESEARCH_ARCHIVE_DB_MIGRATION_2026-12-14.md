# Research archive database migration — 2026-12-14

## Scope

This change records a migration already applied to the separate Supabase **Adrian Mind OS Research** project (`lbihuejheootbhitjhvf`). It is not an application/production database migration and must not be copied into the app's production migration chain.

## Applied migration

- Migration: `20261214125630_revoke_archive_truncate_from_api_roles`
- Purpose: remove unnecessary table-level `TRUNCATE` grants from the API roles on the four research-archive tables.
- Tables: `public.research_runs`, `public.research_findings`, `public.research_artifacts`, and `public.implementation_tasks`.

```sql
REVOKE TRUNCATE ON TABLE
  public.research_runs,
  public.research_findings,
  public.research_artifacts,
  public.implementation_tasks
FROM anon, authenticated;
```

## Verification performed

After the migration, `information_schema.role_table_grants` was queried for the four tables:

- `anon` and `authenticated` no longer have `TRUNCATE` on any of the four tables.
- `service_role` retains its existing SELECT/INSERT/UPDATE/DELETE access.
- The Supabase migration history contains both the original archive-table migration and this follow-up migration.

## Deliberate non-changes

- No RLS policies were added. The four tables have RLS enabled with no policies; access remains denied by default for roles subject to RLS. Policy design requires a separate review of the intended archive writer/read paths.
- No broader grants were revoked because the archive's service-role writer requirements must remain intact.
- No production application database, application code, credentials, deployment, or live provider was changed by this migration.
