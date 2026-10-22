-- #255: a reconnection changed the account and the Connectors have not yet confirmed they load the Connection again;
-- a state of the row, so a lost or late word asks for the full load again rather than never.
ALTER TABLE "connection" ADD COLUMN "full_load_pending" boolean DEFAULT false NOT NULL;
