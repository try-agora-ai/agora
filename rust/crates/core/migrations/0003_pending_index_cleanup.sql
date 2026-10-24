-- #324: a removed document whose chunks Qdrant may still hold. The row is written by the same statement that marks the
-- document removed, and deleted once Qdrant confirms the deletion: a removal that fails after marking leaves it, and
-- the next write of the document finishes the cleanup. Rows removed before this table existed are not pending.

-- The key the cleanup's foreign key needs: a pending cleanup names a document of its own workspace and data source.
ALTER TABLE document ADD CONSTRAINT document_workspace_data_source_id_key UNIQUE (workspace_id, data_source_id, id);

CREATE TABLE pending_index_cleanup (
  -- Ordered by time (ADR-0013).
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  data_source_id uuid NOT NULL,
  -- The removed row, whose id is the key of its chunks in Qdrant. A restored document gets a new row (ADR-0024), so
  -- the cleanup never reaches the chunks of the restored revision.
  document_id uuid NOT NULL UNIQUE,
  -- The Qdrant collection that holds the chunks, the one of the model at the removal: after a change of model, the
  -- cleanup still reaches them.
  collection text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, data_source_id, document_id) REFERENCES document (workspace_id, data_source_id, id)
);
