-- #507: a write that is about to put chunks in Qdrant, recorded before it does, under the document's lock. The
-- transaction that publishes the document deletes it; a write that fails after Qdrant leaves it. Its retry finds the
-- key of a new document here and writes under it again, so the same point ids are overwritten instead of left under a
-- key no row publishes; and what nobody retries is reached through it.
CREATE TABLE index_write (
  -- Ordered by time (ADR-0013).
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  data_source_id uuid NOT NULL,
  -- The id of the document at the source.
  external_id text NOT NULL,
  -- The key of the chunks in Qdrant: the id of the document's row, or the one its publication will create.
  document_key uuid NOT NULL,
  -- The Qdrant collection the write puts the chunks in (#372).
  collection text NOT NULL,
  -- The generation of the last write that recorded it (#323): what the chunks it wrote carry.
  generation bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- When a write last recorded it: the sweep's grace counts from here, not from the first write.
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_key, collection),
  -- A write never points at another workspace's data source.
  FOREIGN KEY (workspace_id, data_source_id) REFERENCES data_source (workspace_id, id)
);
CREATE INDEX index_write_document ON index_write (workspace_id, data_source_id, external_id);
