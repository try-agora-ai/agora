-- #1165 (ADR-0133): a workspace's ChatGPT subscription (Codex), connected by device code; the vault keeps and renews
-- its tokens as any other credential's.
ALTER TABLE credential DROP CONSTRAINT credential_provider_check;
ALTER TABLE credential ADD CONSTRAINT credential_provider_check
  CHECK (provider IN ('notion', 'google_drive', 'mcp', 'openai_codex'));

-- A device code the API started and the person has not finished at the provider. The provider's device id is what
-- polling needs, and it is sealed with the workspace and the Connection as associated data; the user code is the one
-- the screen shows. `next_poll_at` keeps the vault from asking faster than the provider's interval, whatever the API
-- does; a flow ends `connected` (with its credential), `denied` or `expired`, and is not asked again.
CREATE TABLE device_authorization (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('openai_codex')),
  encrypted_device_code bytea NOT NULL,
  key_version smallint NOT NULL,
  user_code text NOT NULL,
  interval_seconds integer NOT NULL CHECK (interval_seconds >= 0),
  next_poll_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'connected', 'denied', 'expired')),
  credential_id uuid REFERENCES credential (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT device_authorization_connected_with_credential CHECK ((status = 'connected') = (credential_id IS NOT NULL))
);

CREATE INDEX device_authorization_workspace ON device_authorization (workspace_id, id);
