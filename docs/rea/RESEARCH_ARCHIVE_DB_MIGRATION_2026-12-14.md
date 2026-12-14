# Research archive database privilege hardening — 2026-12-14

## Scope

These migrations were applied to the separate Supabase **Adrian Mind OS Research** project (`lbihuejheootbhitjhvf`). This is a dedicated research-archive database, not the application/production database. Do not copy these migrations into the app's production migration chain.

Affected tables:

- `public.research_runs`
- `public.research_findings`
- `public.research_artifacts`
- `public.implementation_tasks`

## Applied migrations

### 1. Remove TRUNCATE from API roles

- Migration: `20261214125630_revoke_archive_truncate_from_api_roles`

```sql
REVOKE TRUNCATE ON TABLE
  public.research_runs,
  public.research_findings,
  public.research_artifacts,
  public.implementation_tasks
FROM anon, authenticated;
```

### 2. Remove all table-level privileges from API roles

- Migration: `20261214125845_revoke_archive_api_role_table_privileges`

```sql
REVOKE ALL PRIVILEGES ON TABLE
  public.research_runs,
  public.research_findings,
  public.research_artifacts,
  public.implementation_tasks
FROM anon, authenticated;
```

The second migration removes the remaining table-level SELECT/INSERT/UPDATE/DELETE/REFERENCES/TRIGGER privileges as well. The archive remains service-role operated.

## Verification performed

After both migrations, `information_schema.role_table_grants` was queried across all four tables and the three relevant roles:

- No table-level grants remain for `anon` or `authenticated` on any of the four tables.
- `service_role` retains its existing SELECT/INSERT/UPDATE/DELETE and supporting table privileges on all four tables.
- Supabase migration history contains the original archive-table migration and both hardening migrations.

## Deliberate non-changes

- No RLS policies were added. RLS remains enabled with no policies; the archive is not exposed through client-role table access. Any future client-facing access must receive an explicit, narrowly scoped policy and grants after its use case is reviewed.
- No service-role privileges were revoked, preserving the existing trusted archive writer.
- No application/production database, application code, credentials, deployment, or live provider was changed by these migrations.
