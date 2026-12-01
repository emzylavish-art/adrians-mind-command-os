-- Payload-free, owner-specific invalidation after committed changes.
-- No new table, credential or externally accessible record is introduced.
create or replace function public.adrian_nexus_notify() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare owner_key text;
begin
  if TG_ARGV[0] = 'user_id' then
    if TG_OP = 'DELETE' then owner_key := OLD.user_id; else owner_key := NEW.user_id; end if;
  elsif TG_ARGV[0] = 'owner_id' then
    if TG_OP = 'DELETE' then owner_key := OLD.owner_id; else owner_key := NEW.owner_id; end if;
  else
    return null;
  end if;
  if owner_key is not null and owner_key <> '' then
    perform pg_notify('adrian_nexus_' || md5(owner_key), 'changed');
  end if;
  return null;
end;
$$;

do $$
declare target text[];
begin
  foreach target slice 1 in array array[
    ['mind_snapshot','user_id'],['mind_control','user_id'],
    ['mind_usage_ledger','user_id'],['mind_ai_providers','user_id'],
    ['mind_mcp_registry','user_id'],['mind_oauth_connections','owner_id'],
    ['mind_notion_workspaces','owner_id'],['mind_pc_agents','owner_id'],
    ['mind_pc_jobs','owner_id'],['mind_managed_browser_control','user_id'],
    ['mind_kimi_session','user_id'],['mind_kimi_runtime','user_id'],
    ['mind_media_jobs','owner_id'],['mind_dispatch_policy','user_id'],
    ['mind_financial_policy','user_id'],['mind_financial_ledger','user_id'],
    ['mind_financial_approval','user_id'],['mind_research_report','owner_id'],
    ['mind_skill_preferences','owner_id'],['mind_skill_execution','owner_id']
  ] loop
    if exists(select 1 from pg_attribute where attrelid=to_regclass('public.' || target[1]) and attname=target[2] and not attisdropped) then
      execute format('drop trigger if exists adrian_nexus_change on public.%I',target[1]);
      execute format('create trigger adrian_nexus_change after insert or update or delete on public.%I for each row execute function public.adrian_nexus_notify(%L)',target[1],target[2]);
    end if;
  end loop;
end;
$$;
