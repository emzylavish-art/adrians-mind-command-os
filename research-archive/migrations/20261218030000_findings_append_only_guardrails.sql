create or replace function public.guard_research_archive_append_only()
returns trigger language plpgsql set search_path = pg_catalog as $guard$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception using errcode = '55000', message = 'Research archive history is append-only; deletion and truncation are prohibited.';
  end if;
  if tg_table_name = 'research_runs' then
    if old.id is distinct from new.id or old.lane is distinct from new.lane or old.source_run_id is distinct from new.source_run_id or old.report_title is distinct from new.report_title or old.full_report is distinct from new.full_report or old.source_system is distinct from new.source_system or old.created_at is distinct from new.created_at then
      raise exception using errcode = '55000', message = 'Research run identity and report content are immutable.';
    end if;
  elsif tg_table_name = 'research_artifacts' then
    if old.id is distinct from new.id or old.artifact_type is distinct from new.artifact_type or old.title is distinct from new.title or old.content is distinct from new.content or old.source_uri is distinct from new.source_uri or old.created_at is distinct from new.created_at then
      raise exception using errcode = '55000', message = 'Research artifact identity and source content are immutable.';
    end if;
  elsif tg_table_name = 'research_findings' then
    if old.id is distinct from new.id or old.stable_key is distinct from new.stable_key or old.lane is distinct from new.lane or old.title is distinct from new.title or old.created_at is distinct from new.created_at then
      raise exception using errcode = '55000', message = 'Research finding identity is immutable; update status, evidence and metadata instead.';
    end if;
  end if;
  return new;
end; $guard$;
drop trigger if exists research_findings_append_only_row_guard on public.research_findings;
create trigger research_findings_append_only_row_guard before update or delete on public.research_findings for each row execute function public.guard_research_archive_append_only();
drop trigger if exists research_findings_append_only_truncate_guard on public.research_findings;
create trigger research_findings_append_only_truncate_guard before truncate on public.research_findings for each statement execute function public.guard_research_archive_append_only();

-- Task records remain mutable for status/evidence updates, but their history cannot be deleted or truncated.
drop trigger if exists implementation_tasks_append_only_delete_guard on public.implementation_tasks;
create trigger implementation_tasks_append_only_delete_guard
  before delete on public.implementation_tasks
  for each row execute function public.guard_research_archive_append_only();
drop trigger if exists implementation_tasks_append_only_truncate_guard on public.implementation_tasks;
create trigger implementation_tasks_append_only_truncate_guard
  before truncate on public.implementation_tasks
  for each statement execute function public.guard_research_archive_append_only();
