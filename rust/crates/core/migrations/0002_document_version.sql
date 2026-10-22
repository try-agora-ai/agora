-- #288: the last version a caller gave for a write of a document, upsert or removal, that the Core applied. It is kept
-- by the document's source id, not by its row: a removed document keeps it, so an older upsert arriving after the
-- removal is refused, and so does one the Core never had, removed before any upsert reached it.
CREATE TABLE document_version (
  workspace_id uuid NOT NULL,
  data_source_id uuid NOT NULL,
  external_id text NOT NULL,
  version bigint NOT NULL CHECK (version >= 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (data_source_id, external_id),
  FOREIGN KEY (workspace_id, data_source_id) REFERENCES data_source (workspace_id, id)
);
