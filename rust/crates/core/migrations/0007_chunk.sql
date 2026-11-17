-- ADR-0127 (#1073): the chunks and their vectors live here, with pgvector, next to the documents they belong to. A
-- write replaces a document's chunks in the same transaction that publishes its row, and a removal deletes them in the
-- transaction that marks it: no chunk is ever without its published row, nor a published row without its chunks.
-- What only existed to keep a second store in step with this one goes: the record of writes before the index (#507),
-- the pending cleanups (#324, #372) and the collection of each document (#372).
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE chunk (
  -- Ordered by time (ADR-0013).
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  data_source_id uuid NOT NULL,
  -- Only the chunks of the revision the row published: the write replaces them in the transaction that publishes it.
  document_id uuid NOT NULL,
  chunk_offset integer NOT NULL CHECK (chunk_offset >= 0),
  -- Hash of the chunk's text: a new revision reuses the vector of a chunk whose text it already had.
  chunk_hash text NOT NULL,
  text text NOT NULL,
  -- The embedding model of the vector: vectors of different models do not compare, and a search reads only its own.
  model text NOT NULL,
  -- Without a dimension: each model has its own, and its own index below, over the vector cast to it.
  embedding vector NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, chunk_offset),
  -- A chunk never points at another workspace's document or data source.
  FOREIGN KEY (workspace_id, data_source_id, document_id) REFERENCES document (workspace_id, data_source_id, id)
    ON DELETE CASCADE
);

-- The filter of every search starts with the workspace; the removal of a data source deletes by it too.
CREATE INDEX chunk_workspace_data_source ON chunk (workspace_id, data_source_id);
-- HNSW by cosine distance, one per model, over the vector cast to the model's dimension: the search orders by the same
-- expression and names the model as a literal, so the planner can use it (`index::ChunkIndex::search_sql`). A new model
-- needs its own index here.
CREATE INDEX chunk_embedding_text_embedding_3_small ON chunk
  USING hnsw ((embedding::vector(1536)) vector_cosine_ops) WHERE model = 'text-embedding-3-small';
-- The fake embedder of the tests, development and the journeys (#504).
CREATE INDEX chunk_embedding_fake_v1 ON chunk
  USING hnsw ((embedding::vector(256)) vector_cosine_ops) WHERE model = 'fake-v1';

DROP TABLE index_write;
DROP TABLE pending_index_cleanup;
ALTER TABLE document DROP COLUMN collection;
