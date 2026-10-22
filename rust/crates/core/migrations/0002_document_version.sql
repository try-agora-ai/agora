-- #288: the last version a caller gave for a write of a document, upsert or removal, that the Core applied. It is kept
-- by the document's source id, not by its row: a removed document keeps it, so an older upsert arriving after the
-- removal is refused, and so does one the Core never had, removed before any upsert reached it.
CREATE TABLE document_version (
  -- Ordered by time (ADR-0013), made by the Core when the document's first versioned write is applied.
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  data_source_id uuid NOT NULL,
  external_id text NOT NULL,
  version bigint NOT NULL CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (data_source_id, external_id),
  FOREIGN KEY (workspace_id, data_source_id) REFERENCES data_source (workspace_id, id)
);
