-- #255: which authorization of the Owner the tokens came from. A connection is the first, and each reconnection or
-- replacement of the tokens is the next one; a renewal keeps it, so the API can invalidate the tokens of an
-- authorization it refused even after they were renewed, and tell the newer of two reconnections.
ALTER TABLE credential ADD COLUMN grant_number bigint NOT NULL DEFAULT 1;
