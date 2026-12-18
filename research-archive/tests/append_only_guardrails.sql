-- Manual/CI database regression contract for the dedicated Adrian Mind OS Research archive.
-- Run inside a disposable Supabase branch or a transaction that is rolled back.
do $test$
declare rid uuid; aid uuid; tid uuid; hit boolean;
begin
  select id into rid from public.research_runs order by created_at desc limit 1;
  select id into aid from public.research_artifacts order by created_at desc limit 1;
  select id into tid from public.implementation_tasks order by created_at desc limit 1;
  if rid is null or aid is null or tid is null then raise exception 'fixture rows unavailable'; end if;
  hit := false;
  begin update public.research_runs set full_report = full_report || ' mutation-probe' where id = rid;
  exception when sqlstate '55000' then hit := true; end;
  if not hit then raise exception 'run report mutation was not blocked'; end if;
  hit := false;
  begin delete from public.research_runs where id = rid;
  exception when sqlstate '55000' then hit := true; end;
  if not hit then raise exception 'run deletion was not blocked'; end if;
  hit := false;
  begin truncate table public.research_runs cascade;
  exception when sqlstate '55000' then hit := true; end;
  if not hit then raise exception 'run truncation was not blocked'; end if;
  hit := false;
  begin update public.research_artifacts set content = content || ' mutation-probe' where id = aid;
  exception when sqlstate '55000' then hit := true; end;
  if not hit then raise exception 'artifact content mutation was not blocked'; end if;
  hit := false;
  begin delete from public.research_artifacts where id = aid;
  exception when sqlstate '55000' then hit := true; end;
  if not hit then raise exception 'artifact deletion was not blocked'; end if;
  hit := false;
  begin truncate table public.research_artifacts;
  exception when sqlstate '55000' then hit := true; end;
  if not hit then raise exception 'artifact truncation was not blocked'; end if;
  hit := false;
  begin update public.implementation_tasks set title = title || ' mutation-probe' where id = tid;
  exception when sqlstate '55000' then hit := true; end;
  if not hit then raise exception 'task title mutation was not blocked'; end if;
  hit := false;
  begin delete from public.implementation_tasks where id = tid;
  exception when sqlstate '55000' then hit := true; end;
  if not hit then raise exception 'implementation task deletion was not blocked'; end if;
  hit := false;
  begin truncate table public.implementation_tasks;
  exception when sqlstate '55000' then hit := true; end;
  if not hit then raise exception 'implementation task truncation was not blocked'; end if;
  update public.research_runs set metadata = metadata where id = rid;
  update public.research_artifacts set metadata = metadata where id = aid;
  update public.implementation_tasks set status = status, verification_notes = verification_notes where id = tid;
  raise exception using errcode = 'P0001', message = 'rollback append-only verification fixture';
exception when sqlstate 'P0001' then
  if sqlerrm <> 'rollback append-only verification fixture' then raise; end if;
end;
$test$;