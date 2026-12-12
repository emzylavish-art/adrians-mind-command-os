-- Keep each owner-authenticated Gmail identity as its own encrypted grant record.
-- mind_oauth_connections remains the compatibility/default active connection row.
CREATE TABLE IF NOT EXISTS mind_oauth_gmail_accounts (
  owner_id text NOT NULL,
  external_account_id text NOT NULL,
  record jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, external_account_id)
);

-- Preserve the currently connected Gmail account when upgrading from the single-account schema.
INSERT INTO mind_oauth_gmail_accounts(owner_id, external_account_id, record)
SELECT owner_id, external_account_id,
       jsonb_build_object(
         'ownerId', owner_id,
         'connector', connector,
         'accessTokenEnc', access_token_enc,
         'refreshTokenEnc', refresh_token_enc,
         'workspaceName', workspace_name,
         'workspaceId', workspace_id,
         'botId', bot_id,
         'accountLabel', account_label,
         'grantGeneration', grant_generation,
         'externalAccountId', external_account_id,
         'connectedAt', connected_at,
         'tokenType', token_type,
         'scopes', scopes,
         'expiresAt', expires_at,
         'scopeEvidence', scope_source
       )
FROM mind_oauth_connections
WHERE connector = 'gmail' AND external_account_id IS NOT NULL
ON CONFLICT(owner_id, external_account_id) DO NOTHING;

CREATE INDEX IF NOT EXISTS mind_oauth_gmail_accounts_owner_updated
ON mind_oauth_gmail_accounts(owner_id, updated_at DESC);
