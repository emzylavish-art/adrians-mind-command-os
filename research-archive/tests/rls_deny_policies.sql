do $test$
declare policy_count integer; table_name text; role_name text;
begin
  select count(*) into policy_count from pg_policies
  where schemaname = 'public' and tablename in ('research_runs','research_findings','research_artifacts','implementation_tasks')
    and policyname in ('research_runs_deny_client_roles','research_findings_deny_client_roles','research_artifacts_deny_client_roles','implementation_tasks_deny_client_roles')
    and permissive = 'RESTRICTIVE' and cmd = 'ALL' and qual = 'false' and with_check = 'false'
    and roles @> array['anon','authenticated']::name[];
  if policy_count <> 4 then raise exception 'expected four restrictive deny policies, got %', policy_count; end if;
  foreach table_name in array array['research_runs','research_findings','research_artifacts','implementation_tasks'] loop
    foreach role_name in array array['anon','authenticated'] loop
      if has_table_privilege(role_name, format('public.%I', table_name), 'SELECT')
        or has_table_privilege(role_name, format('public.%I', table_name), 'INSERT')
        or has_table_privilege(role_name, format('public.%I', table_name), 'UPDATE')
        or has_table_privilege(role_name, format('public.%I', table_name), 'DELETE')
        or has_table_privilege(role_name, format('public.%I', table_name), 'TRUNCATE') then
        raise exception 'unexpected client table privilege: % on %', role_name, table_name;
      end if;
    end loop;
  end loop;
end;
$test$;