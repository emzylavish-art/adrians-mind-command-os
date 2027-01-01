-- Phase 4 restrictive per-tenant Row Level Security policies across all 59 mind_* tables (BUG-207).
-- Idempotent: drops/recreates each <table_name>_tenant_isolation policy safely on re-run.
-- Note: Deliberately does NOT enable FORCE ROW LEVEL SECURITY yet so existing table-owner
-- Node/PGlite server paths continue working until per-query `SET LOCAL app.current_user_id`
-- transaction scoping is rolled out across every backend repository method.

CREATE OR REPLACE FUNCTION public.mind_rls_actor_id()
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('app.current_user_id', true), ''),
    NULLIF(current_setting('request.jwt.claim.sub', true), '')
  );
$$;

DO $$
DECLARE
  tbl text;
  owner_tables text[] := ARRAY[
    'mind_execution_receipt',
    'mind_mcp_call_approvals',
    'mind_media_jobs',
    'mind_media_operations',
    'mind_notion_operation',
    'mind_notion_operation_status',
    'mind_notion_workspaces',
    'mind_oauth_connections',
    'mind_oauth_gmail_accounts',
    'mind_oauth_pending',
    'mind_oauth_recovery',
    'mind_oauth_refresh_claim',
    'mind_pc_agents',
    'mind_pc_events',
    'mind_pc_jobs',
    'mind_rate_window',
    'mind_research_report',
    'mind_research_report_version',
    'mind_resource_day',
    'mind_resource_operation',
    'mind_resource_policy',
    'mind_skill_execution',
    'mind_skill_preferences'
  ];
  user_tables text[] := ARRAY[
    'mind_account_attachment',
    'mind_agent',
    'mind_agent_event',
    'mind_agent_run',
    'mind_ai_providers',
    'mind_audit',
    'mind_chat',
    'mind_connection',
    'mind_control',
    'mind_deployment',
    'mind_dispatch_bucket',
    'mind_dispatch_policy',
    'mind_environment_model_catalogs',
    'mind_file',
    'mind_financial_approval',
    'mind_financial_ledger',
    'mind_financial_policy',
    'mind_financial_reconciliation',
    'mind_kimi_approval',
    'mind_kimi_event',
    'mind_kimi_extension',
    'mind_kimi_file',
    'mind_kimi_runtime',
    'mind_kimi_session',
    'mind_mailbox',
    'mind_mcp_registry',
    'mind_memory',
    'mind_memory_policy',
    'mind_model_execution',
    'mind_project',
    'mind_schedule',
    'mind_snapshot',
    'mind_tool_run',
    'mind_usage',
    'mind_usage_ledger',
    'mind_verified_free_pricing'
  ];
BEGIN
  FOREACH tbl IN ARRAY owner_tables LOOP
    IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_tenant_isolation', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL USING (owner_id = public.mind_rls_actor_id()) WITH CHECK (owner_id = public.mind_rls_actor_id())',
        tbl || '_tenant_isolation',
        tbl
      );
    END IF;
  END LOOP;

  FOREACH tbl IN ARRAY user_tables LOOP
    IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_tenant_isolation', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL USING (user_id = public.mind_rls_actor_id()) WITH CHECK (user_id = public.mind_rls_actor_id())',
        tbl || '_tenant_isolation',
        tbl
      );
    END IF;
  END LOOP;
END $$;
