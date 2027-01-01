-- Enable Row Level Security on all remaining mind_* tables (BUG-207)
-- and add composite owner/expiry indexes for approval/OAuth cleanup paths (BUG-209).
-- Uses IF EXISTS / IF NOT EXISTS so re-runs and partial schemas remain idempotent.
-- Note: Existing server connections running as table owner/service role bypass RLS
-- until explicit restrictive policies/roles are enforced in Phase 4.

ALTER TABLE IF EXISTS public.mind_account_attachment ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_agent ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_agent_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_agent_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_ai_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_chat ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_connection ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_control ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_deployment ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_dispatch_bucket ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_dispatch_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_environment_model_catalogs ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_execution_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_file ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_financial_approval ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_financial_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_financial_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_financial_reconciliation ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_kimi_approval ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_kimi_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_kimi_extension ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_kimi_file ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_kimi_runtime ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_kimi_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_mailbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_mcp_call_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_mcp_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_media_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_media_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_memory_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_model_execution ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_notion_operation ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_notion_operation_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_notion_workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_oauth_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_oauth_gmail_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_oauth_pending ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_oauth_recovery ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_oauth_refresh_claim ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_pc_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_pc_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_pc_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_project ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_rate_window ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_research_report ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_research_report_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_resource_day ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_resource_operation ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_resource_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_skill_execution ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_skill_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_tool_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.mind_verified_free_pricing ENABLE ROW LEVEL SECURITY;

-- Composite owner + expiry indexes for faster per-owner lookup and pruning (BUG-209)
CREATE INDEX IF NOT EXISTS mind_mcp_call_approvals_owner_expires_idx
  ON public.mind_mcp_call_approvals (owner_id, expires_at);

CREATE INDEX IF NOT EXISTS mind_oauth_pending_owner_expires_idx
  ON public.mind_oauth_pending (owner_id, expires_at);
