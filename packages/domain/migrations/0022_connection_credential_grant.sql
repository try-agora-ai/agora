-- #255: the vault's authorization the Connection shows, so the late answer of an older reconnection does not write
-- over a newer one.
ALTER TABLE "connection" ADD COLUMN "credential_grant" bigint;
