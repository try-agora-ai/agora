-- #673 (ADR-0078, the note of ADR-0043): a Tool's member connects their own account on the Tool's Connection. The
-- credential of the workspace's connection is the one without a person; each person has at most one in use. The person
-- is also in the associated data of every sealed value of their credential (src/cipher.rs).
ALTER TABLE credential ADD COLUMN user_id uuid;
-- The scope the workspace's authorization asked for, so a person's authorization asks for the same (#673).
ALTER TABLE credential ADD COLUMN scope text;
DROP INDEX credential_connection_in_use;
-- NULLS NOT DISTINCT: the workspace's credential, without a person, is one per Connection too.
CREATE UNIQUE INDEX credential_connection_in_use ON credential (workspace_id, connection_id, user_id)
  NULLS NOT DISTINCT WHERE status <> 'retired';

-- The person a pending authorization is for; null for the workspace's connection.
ALTER TABLE oauth_authorization ADD COLUMN user_id uuid;
