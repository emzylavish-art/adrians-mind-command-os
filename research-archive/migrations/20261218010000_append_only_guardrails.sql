create or replace function public.guard_research_archive_append_only()
returns trigger
language plpgsql
set search_path = pg_catalog
as $guard$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception using errcode = '55000', message = 'Research archive history is append-only; deletion and truncation are prohibited.';
  end if;
  if tg_table_name = 'research_runs' and (
    old.id is distinct from new.id or
    old.lane is distinct from new.lane or
    old.source_run_id is distinct from new.source_run_id or
    old.report_title is distinct from new.report_title or
    old.full_report is distinct from new.full_report or
    old.source_system is distinct from new.source_system or
    old.created_at is distinct from new.created_at
  ) then
    raise exception using errcode = '55000', message = 'Research run identity and report content are immutable; append a correction or update permitted metadata instead.';
  end if;
  if tg_table_name = 'research_artifacts' and (
    old.id is distinct from new.id or
    old.artifact_type is distinct from new.artifact_type or
    old.title is distinct from new.title or
    old.content is distinct from new.content or
    old.source_uri is distinct from new.source_uri or
    old.created_at is distinct from new.created_at
  ) then
    raise exception using errcode = '55000', message = 'Research artifact identity and source content are immutable; append a new artifact for corrections.';
  end if;
  return new;
end;
$guard$;
revoke all on function public.guard_research_archive_append_only() from public, anon, authenticated;
drop trigger if exists research_runs_append_only_row_guard on public.research_runs;
create trigger research_runs_append_only_row_guard before update or delete on public.research_runs for each row execute function public.guard_research_archive_append_only();
drop trigger if exists research_runs_append_only_truncate_guard on public.research_runs;
create trigger research_runs_append_only_truncate_guard before truncate on public.research_runs for each statement execute function public.guard_research_archive_append_only();
drop trigger if exists research_artifacts_append_only_row_guard on public.research_artifacts;
create trigger research_artifacts_append_only_row_guard before update or delete on public.research_artifacts for each row execute function public.guard_research_archive_append_only();
drop trigger if exists research_artifacts_append_only_truncate_guard on public.research_artifacts;
create trigger research_artifacts_append_only_truncate_guard before truncate on public.research_artifacts for each statement execute function public.guard_research_archive_append_only();
comment on function public.guard_research_archive_append_only() is 'Protects research run and artifact history from destructive mutation while permitting controlled metadata and provenance corrections.';