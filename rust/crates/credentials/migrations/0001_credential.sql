-- The vault's own database (ADR-0004): one credential per Connection, with its tokens sealed (src/cipher.rs).
CREATE TABLE credential (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  -- The Connection on the API's side. With the workspace, it is the associated data of every sealed value.
  connection_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('notion', 'google_drive')),
  -- Nonce, ciphertext and tag; never the token in plain text.
  encrypted_access_token bytea NOT NULL,
  encrypted_refresh_token bytea,
  -- The key that sealed both tokens: the one of the environment (1) until #99 brings the KMS's versions.
  key_version smallint NOT NULL,
  access_token_expires_at timestamptz,
  -- The account at the provider that granted the tokens (a Notion workspace, a Google account).
  account_id text NOT NULL,
  account_name text,
  account_email text,
  -- `invalid` when the provider stops accepting the tokens; `retired` is the logical deletion (ADR-0024).
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invalid', 'retired')),
  retired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT credential_retired_at_with_status CHECK ((status = 'retired') = (retired_at IS NOT NULL))
);

-- One credential in use per Connection; after it is retired the Connection can store a new one (ADR-0024).
CREATE UNIQUE INDEX credential_connection_in_use ON credential (workspace_id, connection_id)
  WHERE status <> 'retired';
