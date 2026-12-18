do $test$
declare fid uuid; hit boolean;
begin
  select id into fid from public.research_findings order by created_at desc limit 1;
  if fid is null then raise exception 'finding fixture unavailable'; end if;
  hit := false;
  begin update public.research_findings set stable_key = stable_key || '-mutation-probe' where id = fid;
  exception when sqlstate '55000' then hit := true; end;
  if not hit then raise exception 'finding stable_key mutation was not blocked'; end if;
  hit := false;
  begin delete from public.research_findings where id = fid;
  exception when sqlstate '55000' then hit := true; end;
  if not hit then raise exception 'finding deletion was not blocked'; end if;
  hit := false;
  begin truncate table public.research_findings cascade;
  exception when sqlstate '55000' then hit := true; end;
  if not hit then raise exception 'finding truncation was not blocked'; end if;
  update public.research_findings set status = status, evidence = evidence, metadata = metadata where id = fid;
  raise exception using errcode = 'P0001', message = 'rollback findings guard verification fixture';
exception when sqlstate 'P0001' then
  if sqlerrm <> 'rollback findings guard verification fixture' then raise; end if;
end;
$test$;