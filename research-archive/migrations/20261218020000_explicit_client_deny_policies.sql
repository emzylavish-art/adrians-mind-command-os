create policy research_runs_deny_client_roles on public.research_runs as restrictive for all to anon, authenticated using (false) with check (false);
create policy research_findings_deny_client_roles on public.research_findings as restrictive for all to anon, authenticated using (false) with check (false);
create policy research_artifacts_deny_client_roles on public.research_artifacts as restrictive for all to anon, authenticated using (false) with check (false);
create policy implementation_tasks_deny_client_roles on public.implementation_tasks as restrictive for all to anon, authenticated using (false) with check (false);
