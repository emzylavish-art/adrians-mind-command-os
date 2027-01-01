-- Complete tenant-isolation Row Level Security policies for the remaining 30 mind_* tables
-- created prior to migration 0048 (bringing total mind_* table coverage to 89/89:
-- 59 in 0049 + 25 tenant/child policies here + 5 global/service-only tables kept default-deny).
-- Idempotent: drops/recreates each <table_name>_tenant_isolation policy safely on re-run.
-- Note: Deliberately does NOT enable FORCE ROW LEVEL SECURITY yet so existing table-owner
-- Node/PGlite server paths continue working until per-query `SET LOCAL app.current_user_id`
-- transaction scoping is rolled out across every backend repository method.
--
-- Global / service-only tables intentionally left with RLS enabled and NO public policy
-- (default-deny for non-owner/anon roles):
--   mind_skill_forge_catalog_backfill_checkpoint
--   mind_skill_forge_harvest_history
--   mind_skill_forge_harvest_state
--   mind_skill_forge_shared_record
--   mind_worker_heartbeat

DO $$
DECLARE
  tbl text;
  owner_tables text[] := ARRAY[
    'mind_chat_shared_link',
    'mind_imagine_attempts',
    'mind_imagine_days',
    'mind_skill_forge_approvals',
    'mind_skill_forge_catalog',
    'mind_skill_forge_catalog_history',
    'mind_skill_forge_events',
    'mind_skill_forge_grants',
    'mind_skill_forge_owner_record'
  ];
  user_tables text[] := ARRAY[
    'mind_account_photo',
    'mind_account_pin',
    'mind_account_profile',
    'mind_composer_queue_transfer',
    'mind_hyperbrowser_cloud_sessions',
    'mind_hyperbrowser_credentials',
    'mind_kimi_file_write_receipt',
    'mind_kimi_file_write_state',
    'mind_kimi_project_file',
    'mind_managed_browser',
    'mind_managed_browser_control',
    'mind_notification_mark',
    'mind_notification_target',
    'mind_turn_receipt'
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

  -- FK-scoped child tables inherit tenant ownership from their parent table.
  IF to_regclass('public.mind_managed_browser_receipt') IS NOT NULL THEN
    ALTER TABLE public.mind_managed_browser_receipt ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS mind_managed_browser_receipt_tenant_isolation ON public.mind_managed_browser_receipt;
    CREATE POLICY mind_managed_browser_receipt_tenant_isolation
      ON public.mind_managed_browser_receipt
      FOR ALL
      USING (
        EXISTS (
          SELECT 1
          FROM public.mind_managed_browser p
          WHERE p.id = session_id AND p.user_id = public.mind_rls_actor_id()
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1
          FROM public.mind_managed_browser p
          WHERE p.id = session_id AND p.user_id = public.mind_rls_actor_id()
        )
      );
  END IF;

  IF to_regclass('public.mind_notification_delivery') IS NOT NULL THEN
    ALTER TABLE public.mind_notification_delivery ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS mind_notification_delivery_tenant_isolation ON public.mind_notification_delivery;
    CREATE POLICY mind_notification_delivery_tenant_isolation
      ON public.mind_notification_delivery
      FOR ALL
      USING (
        EXISTS (
          SELECT 1
          FROM public.mind_notification_target p
          WHERE p.id = target_id AND p.user_id = public.mind_rls_actor_id()
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1
          FROM public.mind_notification_target p
          WHERE p.id = target_id AND p.user_id = public.mind_rls_actor_id()
        )
      );
  END IF;
END $$;
