-- The Core's own database (ADR-0004): data sources and documents. The chunks and their vectors live in Qdrant.
CREATE TABLE data_source (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  -- The id of the Connection on the caller's side: creating the data source again returns the same row.
  external_id text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('notion', 'google_drive', 'upload')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, external_id),
  -- Target of the composite foreign key of document: a document never points at another workspace's data source.
  UNIQUE (workspace_id, id)
);

CREATE TABLE document (
  -- Also the document's key in Qdrant. A document removed and written again gets a new row (ADR-0024).
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  data_source_id uuid NOT NULL,
  -- The id of the document at the source.
  external_id text NOT NULL,
  title text NOT NULL,
  -- The document's own id first, then its ancestors, nearest first.
  parents text[] NOT NULL CHECK (cardinality(parents) >= 1 AND parents[1] = external_id),
  parent_id text GENERATED ALWAYS AS (parents[2]) STORED,
  kind text NOT NULL,
  source_url text,
  source_updated_at timestamptz NOT NULL,
  -- Hash of the title and the sections as indexed: the same hash means nothing to embed again.
  text_hash text NOT NULL,
  text_bytes bigint NOT NULL,
  truncated boolean NOT NULL,
  chunk_count integer NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT document_removed_at_with_status CHECK ((status = 'removed') = (removed_at IS NOT NULL)),
  FOREIGN KEY (workspace_id, data_source_id) REFERENCES data_source (workspace_id, id)
);

-- ADR-0024: one active document per source id; removed rows stay.
CREATE UNIQUE INDEX document_active_external_id ON document (data_source_id, external_id) WHERE status = 'active';
-- The node list: the children of a node, in title order.
CREATE INDEX document_active_children ON document (data_source_id, parent_id, title, external_id) WHERE status = 'active';
