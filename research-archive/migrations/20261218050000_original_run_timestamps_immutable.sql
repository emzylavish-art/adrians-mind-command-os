create or replace function public.guard_research_archive_append_only()
returns trigger language plpgsql set search_path = pg_catalog as $guard$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception using errcode = '55000', message = 'Research archive history is append-only; deletion and truncation are prohibited.';
  end if;
  if tg_table_name = 'research_runs' then
    if old.id is distinct from new.id or old.lane is distinct from new.lane or old.source_run_id is distinct from new.source_run_id or old.report_title is distinct from new.report_title or old.full_report is distinct from new.full_report or old.source_system is distinct from new.source_system or old.created_at is distinct from new.created_at or old.run_started_at is distinct from new.run_started_at or old.run_completed_at is distinct from new.run_completed_at then
      raise exception using errcode = '55000', message = 'Research run identity, original timestamps and report content are immutable.';
    end if;
  elsif tg_table_name = 'research_artifacts' then
    if old.id is distinct from new.id or old.artifact_type is distinct from new.artifact_type or old.title is distinct from new.title or old.content is distinct from new.content or old.source_uri is distinct from new.source_uri or old.created_at is distinct from new.created_at then
      raise exception using errcode = '55000', message = 'Research artifact identity and source content are immutable.';
    end if;
  elsif tg_table_name = 'research_findings' then
    if old.id is distinct from new.id or old.stable_key is distinct from new.stable_key or old.lane is distinct from new.lane or old.title is distinct from new.title or old.created_at is distinct from new.created_at then
      raise exception using errcode = '55000', message = 'Research finding identity is immutable; update status, evidence and metadata instead.';
    end if;
  elsif tg_table_name = 'implementation_tasks' then
    if old.id is distinct from new.id or old.finding_id is distinct from new.finding_id or old.title is distinct from new.title or old.created_at is distinct from new.created_at then
      raise exception using errcode = '55000', message = 'Implementation task identity is immutable; update status and verification notes instead.';
    end if;
  end if;
  return new;
end; $guard$;
comment on function public.guard_research_archive_append_only() is 'Protects research run identity, original timestamps and report content; artifact/finding/task identity; and denies destructive archive mutation while allowing controlled status, evidence, verification and metadata updates.'
