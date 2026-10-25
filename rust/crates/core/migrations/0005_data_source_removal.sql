-- #316: an Owner removed the Connection of a data source. The row stays, marked (ADR-0024): from then on the data source
-- is as one that does not exist, so a write still on the queue is refused and nothing of it is found. Its documents are
-- marked removed by the same statement, each with its pending cleanup in Qdrant (#324).
ALTER TABLE data_source
  ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  ADD COLUMN removed_at timestamptz,
  ADD CONSTRAINT data_source_removed_at_with_status CHECK ((status = 'removed') = (removed_at IS NOT NULL));
