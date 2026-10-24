-- #324: a removed document whose chunks Qdrant may still hold. The row is written by the same statement that marks the
-- document removed, and deleted once Qdrant confirms the deletion: a removal that fails after marking leaves it, and
-- the next write of the document finishes the cleanup. Rows removed before this table existed are not pending.
CREATE TABLE pending_index_cleanup (
  -- Ordered by time (ADR-0013).
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  data_source_id uuid NOT NULL,
  -- The removed row, whose id is the key of its chunks in Qdrant. A restored document gets a new row (ADR-0024), so
  -- the cleanup never reaches the chunks of the restored revision.
  document_id uuid NOT NULL UNIQUE REFERENCES document (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, data_source_id) REFERENCES data_source (workspace_id, id)
);
