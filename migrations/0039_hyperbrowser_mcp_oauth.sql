-- Hyperbrowser hosted MCP uses public OAuth clients registered with PKCE.
-- The OAuth client ID is public metadata, not a secret; bearer/refresh tokens remain encrypted.
ALTER TABLE mind_oauth_connections ADD COLUMN IF NOT EXISTS oauth_client_id text;
ALTER TABLE mind_oauth_pending ADD COLUMN IF NOT EXISTS oauth_client_id text;
