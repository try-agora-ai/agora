-- #621 (#619): the OAuth client of a remote MCP server's authorization server (issuer), per workspace and return
-- address: registered by the vault (RFC 7591) or given by the catalog. Every authorization at that issuer reuses it.
CREATE TABLE oauth_client (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  issuer text NOT NULL,
  redirect_uri text NOT NULL,
  registration text NOT NULL CHECK (registration IN ('dynamic', 'catalog')),
  client_id text NOT NULL,
  -- Sealed with the workspace and this row's id as associated data (src/cipher.rs); absent for a public client.
  encrypted_client_secret bytea,
  key_version smallint,
  token_endpoint_auth_method text NOT NULL
    CHECK (token_endpoint_auth_method IN ('none', 'client_secret_basic', 'client_secret_post')),
  authorization_endpoint text NOT NULL,
  token_endpoint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT oauth_client_secret_with_key CHECK ((encrypted_client_secret IS NULL) = (key_version IS NULL)),
  CONSTRAINT oauth_client_per_issuer UNIQUE (workspace_id, issuer, redirect_uri),
  CONSTRAINT oauth_client_in_workspace UNIQUE (workspace_id, id)
);

-- An authorization an Owner started and has not come back from: what the exchange of its code needs (#628). The API
-- keeps the state; here it is only its SHA-256, to find the authorization by. The PKCE verifier never leaves the vault.
CREATE TABLE oauth_authorization (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  oauth_client_id uuid NOT NULL,
  state_sha256 bytea NOT NULL,
  -- Sealed with the workspace and the Connection as associated data.
  encrypted_code_verifier bytea NOT NULL,
  key_version smallint NOT NULL,
  -- RFC 8707: the MCP server the tokens are for, sent again at the exchange and at each renewal.
  resource text NOT NULL,
  scope text,
  redirect_uri text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT oauth_authorization_state UNIQUE (workspace_id, state_sha256),
  CONSTRAINT oauth_authorization_client FOREIGN KEY (workspace_id, oauth_client_id)
    REFERENCES oauth_client (workspace_id, id) ON DELETE CASCADE
);
