-- #1165 (ADR-0133): a workspace's ChatGPT subscription (Codex), connected by device code; the vault keeps and renews
-- its tokens as any other credential's.
ALTER TABLE credential DROP CONSTRAINT credential_provider_check;
ALTER TABLE credential ADD CONSTRAINT credential_provider_check
  CHECK (provider IN ('notion', 'google_drive', 'mcp', 'openai_codex'));
-- The target of the device code's foreign key, so a flow only ever points at a credential of its own workspace.
ALTER TABLE credential ADD CONSTRAINT credential_in_workspace UNIQUE (workspace_id, id);

-- A device code the API started and the person has not finished at the provider. Every value that links or connects
-- an account is sealed with the workspace and the Connection as associated data: the provider's device id, the code
-- the screen shows (which links the account in a browser while it lasts) and, once the person approved, the
-- authorization code and its verifier, kept until the exchange succeeds so a provider down for a moment does not lose
-- the approval. `next_poll_at` keeps the vault from asking faster than the provider's interval, whatever the API does,
-- also when the provider failed. A flow ends `connected` (with its credential), `denied` or `expired`, and is not
-- asked again.
CREATE TABLE device_authorization (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('openai_codex')),
  encrypted_device_code bytea NOT NULL,
  encrypted_user_code bytea NOT NULL,
  encrypted_authorization_code bytea,
  encrypted_code_verifier bytea,
  key_version smallint NOT NULL,
  interval_seconds integer NOT NULL CHECK (interval_seconds >= 0),
  next_poll_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'connected', 'denied', 'expired')),
  credential_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT device_authorization_connected_with_credential CHECK ((status = 'connected') = (credential_id IS NOT NULL)),
  CONSTRAINT device_authorization_approval_whole
    CHECK ((encrypted_authorization_code IS NULL) = (encrypted_code_verifier IS NULL)),
  CONSTRAINT device_authorization_credential FOREIGN KEY (workspace_id, credential_id)
    REFERENCES credential (workspace_id, id)
);

CREATE INDEX device_authorization_workspace ON device_authorization (workspace_id, id);
