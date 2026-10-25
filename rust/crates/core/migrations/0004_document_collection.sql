-- #372: the Qdrant collection that holds the chunks of the document's published revision. The collection is the
-- embedding model's (`<prefix>_<model>`), and a change of model or of prefix moves the document to the new one only
-- when it is written again: until then its chunks stay in this one, and every cleanup of the document goes here, not
-- to the collection of the model the Core uses when the cleanup runs.
--
-- The rows written before this migration get it at the Core's start, right after the migrations, as the collection of
-- that start (`store::dangerously_place_unplaced_documents`): the name depends on the Core's configuration, which SQL
-- does not see.
-- A row a Core older than this one writes during a rolling deploy is read as being in the collection of the Core that
-- reads it, the one both share while the model does not change.
ALTER TABLE document ADD COLUMN collection text;

-- #372: a cleanup is now also the old collection of a document that moved to another one, which keeps its row, so a
-- document can have one pending cleanup per collection. `generation` is the generation of the write that moved it
-- (#323): the cleanup deletes only the chunks written by older writes, and never those a newer write of the same row
-- put back in that collection after a change of model back. A removal's cleanup has none and deletes every chunk of
-- the removed row, which no write reaches again (ADR-0024).
ALTER TABLE pending_index_cleanup DROP CONSTRAINT pending_index_cleanup_document_id_key;
ALTER TABLE pending_index_cleanup ADD CONSTRAINT pending_index_cleanup_document_id_collection_key
  UNIQUE (document_id, collection);
ALTER TABLE pending_index_cleanup ADD COLUMN generation bigint;
