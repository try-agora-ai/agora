-- #628 (ADR-0077): a client is the server's, not the issuer's: one server that names the issuer of another must not get
-- that server's client. The clients and the authorizations kept before are dropped (an authorization lasts minutes; the
-- next one registers again). A client is replaced by a new row, never rewritten, so an authorization started with the
-- old one still exchanges its code with it; only one client per key is in use.
DELETE FROM oauth_authorization;
DELETE FROM oauth_client;
ALTER TABLE oauth_client ADD COLUMN resource text NOT NULL;
ALTER TABLE oauth_client ADD COLUMN replaced_at timestamptz;
ALTER TABLE oauth_client DROP CONSTRAINT oauth_client_per_issuer;
CREATE UNIQUE INDEX oauth_client_in_use ON oauth_client (workspace_id, issuer, redirect_uri, resource)
  WHERE replaced_at IS NULL;

-- The token endpoint discovered when the authorization started, for its exchange.
ALTER TABLE oauth_authorization ADD COLUMN token_endpoint text NOT NULL;
CREATE INDEX oauth_authorization_client ON oauth_authorization (workspace_id, oauth_client_id);

-- An MCP server's credential from OAuth: its client, the resource (RFC 8707) and the token endpoint of its renewals.
ALTER TABLE credential
  ADD COLUMN oauth_client_id uuid,
  ADD COLUMN resource text,
  ADD COLUMN token_endpoint text,
  ADD CONSTRAINT credential_oauth_client FOREIGN KEY (workspace_id, oauth_client_id)
    REFERENCES oauth_client (workspace_id, id),
  ADD CONSTRAINT credential_oauth_together
    CHECK ((oauth_client_id IS NULL) = (resource IS NULL) AND (resource IS NULL) = (token_endpoint IS NULL));
CREATE INDEX credential_oauth_client ON credential (workspace_id, oauth_client_id) WHERE oauth_client_id IS NOT NULL;

-- Retiring a credential wipes its tokens in the same write; the row stays, without a secret (ADR-0077, ADR-0043).
ALTER TABLE credential ALTER COLUMN encrypted_access_token DROP NOT NULL;
UPDATE credential SET encrypted_access_token = NULL, encrypted_refresh_token = NULL WHERE status = 'retired';
ALTER TABLE credential ADD CONSTRAINT credential_retired_without_tokens
  CHECK ((status = 'retired') = (encrypted_access_token IS NULL)
    AND (status <> 'retired' OR encrypted_refresh_token IS NULL));
