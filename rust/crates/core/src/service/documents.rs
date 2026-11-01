use std::collections::{HashMap, HashSet};

use tracing::{Instrument, field};
use uuid::Uuid;

use super::text::{check_length, revision, truncate};
use super::{Core, CoreError, RevisionOf};
use crate::contract::{RemoveDocumentRequest, RemoveDocumentResponse, UpsertDocumentRequest, UpsertDocumentResponse};
use crate::embedder::EmbedError;
use crate::ids::{DataSourceId, WorkspaceId};
use crate::index::{ChunkPoint, DocumentPayload};
use crate::split::{self, CHUNK_TOKENS};
use crate::store::{self, DocumentWrite};

/// Texts per call to the embedder, as in Dust: 128 chunks of 512 tokens stay far below OpenAI's limit per request.
const TEXTS_PER_EMBEDDING: usize = 128;

impl Core {
    pub async fn upsert_document(&self, request: UpsertDocumentRequest) -> Result<UpsertDocumentResponse, CoreError> {
        let span = tracing::info_span!(
            "core.upsert",
            chunk_count = field::Empty,
            reused_chunks = field::Empty,
            embedded_chunks = field::Empty,
            truncated = field::Empty,
            embedder_tokens = field::Empty,
            superseded = field::Empty,
        );
        let response = self.upsert_locked(request).instrument(span.clone()).await?;
        span.record("chunk_count", response.chunk_count);
        span.record("reused_chunks", response.reused_chunks);
        span.record("embedded_chunks", response.embedded_chunks);
        span.record("truncated", response.truncated);
        Ok(response)
    }

    async fn upsert_locked(&self, request: UpsertDocumentRequest) -> Result<UpsertDocumentResponse, CoreError> {
        check_length("document_id", &request.document_id, 1, 512)?;
        check_length("title", &request.title, 0, 1024)?;
        check_length("kind", &request.kind, 1, 128)?;
        check_version(request.version)?;
        if request.parents.first() != Some(&request.document_id) || request.parents.len() > 64 {
            return Err(CoreError::InvalidRequest(
                "parents must start with the document's own id and hold at most 64 ids".to_string(),
            ));
        }
        if store::find_data_source(&self.pool, request.workspace_id, request.data_source_id)
            .await?
            .is_none()
        {
            return Err(CoreError::DataSourceNotFound);
        }
        // A connection of its own, closed at the end: if this request is dropped half-way, closing it releases the lock.
        let mut conn = self.pool.acquire().await?.detach();
        let (workspace, data_source) = (request.workspace_id, request.data_source_id);
        store::lock_document(&mut conn, workspace, data_source, &request.document_id).await?;
        let result = self.write_in_order(&mut conn, request).await;
        // Closing the connection releases the lock, on success and on failure alike.
        let _ = sqlx::Connection::close(conn).await;
        result
    }

    /// #288: under the document's lock, so a removal or another upsert of it never reads the version in between.
    async fn write_in_order(
        &self,
        conn: &mut sqlx::PgConnection,
        request: UpsertDocumentRequest,
    ) -> Result<UpsertDocumentResponse, CoreError> {
        let (workspace, data_source, version) = (request.workspace_id, request.data_source_id, request.version);
        let superseded = superseded(conn, workspace, data_source, &request.document_id, version).await?;
        // #324: a removal of the document that failed before its cleanup left its chunks; the restored document has
        // another key, which the cleanup does not reach. Before the write: a write whose connection ends during its
        // own cleanup in Qdrant has published, and answers so (#323).
        let cleanups = self
            .finish_index_cleanups(conn, workspace, data_source, &request.document_id)
            .await;
        if !matches!(cleanups, Ok(0)) {
            self.measure_pending_cleanups().await;
        }
        cleanups?;
        if superseded {
            tracing::Span::current().record("superseded", true);
            return Ok(UpsertDocumentResponse {
                document_id: request.document_id,
                chunk_count: 0,
                reused_chunks: 0,
                embedded_chunks: 0,
                truncated: false,
                text_bytes: 0,
                superseded: true,
            });
        }
        self.write_document(conn, request).await
    }

    /// #323: the chunks of the new revision go to the index next to the old ones, the row and the version are
    /// published in one transaction, and only then the other revisions leave the index. The search shows only the
    /// chunks of the revision the row published, so a write that fails at any step shows nothing of its text, and
    /// the next write of the document cleans what it left. The cleanup removes only what writes older than this one
    /// wrote: if this write lost its lock after publishing, a newer write may have published since.
    async fn write_document(
        &self,
        conn: &mut sqlx::PgConnection,
        request: UpsertDocumentRequest,
    ) -> Result<UpsertDocumentResponse, CoreError> {
        let (workspace, data_source, version) = (request.workspace_id, request.data_source_id, request.version);
        let (sections, text_bytes, truncated) = truncate(request.sections, self.max_text_bytes);
        let text_hash = revision(self.embedder.model(), &request.title, &sections, request.updated_at_ms);
        let generation = store::write_generation(conn).await?;
        let existing = store::find_active_document(conn, workspace, data_source, &request.document_id).await?;
        let collection = self.index.collection();
        // #372: the published revision's chunks are in another collection, the one of the model or prefix before. This
        // write puts the new ones in this collection, and they leave that one once the row says so.
        let moved_from = existing
            .as_ref()
            .and_then(|doc| doc.collection.as_deref())
            .filter(|old| *old != collection);

        // #507: a new document whose first write failed after Qdrant takes the key that write recorded, so its chunks
        // are overwritten instead of left under a key no row publishes.
        let known_key = match &existing {
            Some(doc) => Some(doc.id),
            None => store::abandoned_document_key(conn, workspace, data_source, &request.document_id).await?,
        };
        let mut write = DocumentWrite {
            id: known_key.unwrap_or_else(Uuid::now_v7),
            workspace,
            data_source,
            external_id: &request.document_id,
            title: &request.title,
            parents: &request.parents,
            kind: &request.kind,
            source_url: request.source_url.as_deref(),
            updated_at_ms: request.updated_at_ms,
            text_hash: &text_hash,
            text_bytes,
            truncated,
            chunk_count: 0,
            collection,
        };
        let of = RevisionOf {
            workspace,
            data_source,
            document_key: write.id,
            version,
        };

        let mut lost_chunks = false;
        // #372: after a change of prefix only, the hash is the same, and the count below looks in this collection. It
        // finds the chunks missing, and the write takes the full path; or finds those of a move refused after writing
        // them, and this path publishes it. Both move the document the same way.
        if let Some(doc) = existing.as_ref().filter(|doc| doc.text_hash == text_hash) {
            let chunk_count = u32::try_from(doc.chunk_count).unwrap_or(0);
            // #323: the row's hash says which revision was published, not that the index holds its chunks.
            let points = self.index.count_points(workspace, doc.id, &text_hash).await?;
            lost_chunks = points.of_revision != u64::from(chunk_count);
            if lost_chunks {
                self.revision_divergence(&of, "upsert", points.of_revision);
            } else {
                // The same text and date: nothing to split or embed. The parents are written to the index even when
                // the row has them already: a move whose row write failed left them changed in Qdrant only, and this
                // undoes it. A new date is a new revision (#319, #323), and takes the path below without embedding.
                self.index.set_parents(workspace, doc.id, &request.parents).await?;
                write.chunk_count = chunk_count;
                publish(
                    conn,
                    &write,
                    version,
                    moved_from.map(|old| (old, generation)),
                    generation,
                )
                .await?;
                if points.all != points.of_revision {
                    self.revision_divergence(&of, "upsert", points.all - points.of_revision);
                    self.index
                        .delete_other_revisions(workspace, doc.id, &text_hash, generation)
                        .await?;
                    self.revision_repair(&of, "stale_chunks");
                }
                if moved_from.is_some() {
                    self.finish_move(conn, workspace, data_source, &request.document_id)
                        .await?;
                }
                tracing::Span::current().record("embedder_tokens", 0);
                return Ok(UpsertDocumentResponse {
                    document_id: request.document_id.clone(),
                    chunk_count,
                    reused_chunks: chunk_count,
                    embedded_chunks: 0,
                    truncated,
                    text_bytes,
                    superseded: false,
                });
            }
        }

        let tree = split::document_tree(&request.title, &sections);
        let chunks = split::split(&self.tokenizer, CHUNK_TOKENS, &tree)?;
        let hashes: Vec<String> = chunks
            .iter()
            .map(|chunk| blake3::hash(chunk.as_bytes()).to_hex().to_string())
            .collect();

        // Chunks already embedded for this document keep their vector (Dust's cache by the hash of the chunk's text).
        // #507: also those of a write of a new document that failed after embedding, whose key this write took.
        let mut vectors = match known_key {
            Some(key) => self.index.vectors_by_chunk_hash(workspace, key).await?,
            None => HashMap::new(),
        };
        let reused_chunks = hashes.iter().filter(|hash| vectors.contains_key(*hash)).count();
        let mut seen = HashSet::new();
        let missing: Vec<(String, String)> = hashes
            .iter()
            .zip(&chunks)
            .filter(|(hash, _)| !vectors.contains_key(*hash) && seen.insert((*hash).clone()))
            .map(|(hash, chunk)| (hash.clone(), chunk.clone()))
            .collect();
        let mut tokens = 0;
        for batch in missing.chunks(TEXTS_PER_EMBEDDING) {
            let texts: Vec<String> = batch.iter().map(|(_, text)| text.clone()).collect();
            let embeddings = self.embedder.embed(&texts).await?;
            if embeddings.vectors.len() != texts.len() {
                return Err(EmbedError::UnexpectedResponse.into());
            }
            tokens += embeddings.tokens;
            for ((hash, _), vector) in batch.iter().zip(embeddings.vectors) {
                vectors.insert(hash.clone(), vector);
            }
        }
        tracing::Span::current().record("embedder_tokens", tokens);

        let mut points = Vec::with_capacity(chunks.len());
        for (offset, (chunk, hash)) in chunks.into_iter().zip(hashes).enumerate() {
            let vector = vectors.get(&hash).cloned().ok_or(EmbedError::UnexpectedResponse)?;
            let offset = u32::try_from(offset).unwrap_or(u32::MAX);
            points.push(ChunkPoint {
                offset,
                chunk_hash: hash,
                text: chunk,
                vector,
            });
        }
        let chunk_count = u32::try_from(points.len()).unwrap_or(u32::MAX);
        let payload = DocumentPayload {
            workspace,
            data_source,
            document_key: write.id,
            document_id: &request.document_id,
            parents: &request.parents,
            revision: &text_hash,
            generation,
            updated_at_ms: request.updated_at_ms,
        };
        write.chunk_count = chunk_count;
        // #507: from here on, the chunks are reached through the record, even if this write fails.
        store::record_index_write(conn, &write, generation).await?;
        self.index.write_revision(&payload, points).await?;
        if let Err(error) = publish(
            conn,
            &write,
            version,
            moved_from.map(|old| (old, generation)),
            generation,
        )
        .await
        {
            // #316: the data source was removed while this write embedded; its cleanup may have run before these
            // chunks reached the index, so the write takes them out itself. #372: they are in this write's collection;
            // those in the one it was leaving are the removal's, which the unpublished row still points to.
            if matches!(error, CoreError::DataSourceNotFound) {
                self.index
                    .delete_document(write.collection, workspace, write.id, None)
                    .await?;
                store::finish_index_write(conn, &write, generation).await?;
            }
            return Err(error);
        }
        self.index
            .delete_other_revisions(workspace, write.id, &text_hash, generation)
            .await?;
        if moved_from.is_some() {
            self.finish_move(conn, workspace, data_source, &request.document_id)
                .await?;
        }
        if lost_chunks {
            self.revision_repair(&of, "missing_chunks");
        }
        let reused_chunks = u32::try_from(reused_chunks).unwrap_or(u32::MAX);
        Ok(UpsertDocumentResponse {
            document_id: request.document_id.clone(),
            chunk_count,
            reused_chunks,
            embedded_chunks: u32::try_from(missing.len()).unwrap_or(u32::MAX),
            truncated,
            text_bytes,
            superseded: false,
        })
    }

    pub async fn remove_document(&self, request: RemoveDocumentRequest) -> Result<RemoveDocumentResponse, CoreError> {
        check_version(request.version)?;
        let (workspace, data_source) = (request.workspace_id, request.data_source_id);
        // Another workspace's data source, or none: there is nothing to remove, and no version to keep.
        if store::find_data_source(&self.pool, workspace, data_source)
            .await?
            .is_none()
        {
            return Ok(RemoveDocumentResponse {
                removed: false,
                superseded: false,
            });
        }
        // #288: the same lock as an upsert of the document, closed with its connection, as there.
        let mut conn = self.pool.acquire().await?.detach();
        store::lock_document(&mut conn, workspace, data_source, &request.document_id).await?;
        let result = self.remove_in_order(&mut conn, request).await;
        let _ = sqlx::Connection::close(conn).await;
        self.measure_pending_cleanups().await;
        result
    }

    async fn remove_in_order(
        &self,
        conn: &mut sqlx::PgConnection,
        request: RemoveDocumentRequest,
    ) -> Result<RemoveDocumentResponse, CoreError> {
        let (workspace, data_source) = (request.workspace_id, request.data_source_id);
        let external_id = request.document_id.as_str();
        if superseded(conn, workspace, data_source, external_id, request.version).await? {
            // #324: the repetition of a removal that failed before its cleanup may arrive after a newer write.
            self.finish_index_cleanups(conn, workspace, data_source, external_id)
                .await?;
            return Ok(RemoveDocumentResponse {
                removed: false,
                superseded: true,
            });
        }
        // Postgres first: from here on the search drops the document's chunks, even if Qdrant fails below, and the
        // cleanup of its chunks stays pending until Qdrant confirms it (#324).
        let removed =
            store::mark_document_removed(conn, workspace, data_source, external_id, self.index.collection()).await?;
        // Kept even when there was no document: an older upsert that arrives after this removal stays out.
        if let Some(version) = request.version {
            store::record_document_version(conn, workspace, data_source, external_id, version).await?;
        }
        self.finish_index_cleanups(conn, workspace, data_source, external_id)
            .await?;
        Ok(RemoveDocumentResponse {
            removed: removed.is_some(),
            superseded: false,
        })
    }

    /// #372: after a write published the document in this collection, deletes its chunks from the one it left. The
    /// cleanup was recorded with the publication, so a failure here leaves it pending for the next write.
    async fn finish_move(
        &self,
        conn: &mut sqlx::PgConnection,
        workspace: WorkspaceId,
        data_source: DataSourceId,
        external_id: &str,
    ) -> Result<(), CoreError> {
        let cleanups = self
            .finish_index_cleanups(conn, workspace, data_source, external_id)
            .await;
        self.measure_pending_cleanups().await;
        cleanups.map(|_| ())
    }

    /// #324: deletes from Qdrant the chunks of the document's removed rows whose cleanup is pending, this removal's
    /// and any an earlier one left when it failed after marking its row, under the document's lock. Each cleanup is
    /// finished only once Qdrant confirmed it, so a failure here leaves it pending for the next write.
    pub(super) async fn finish_index_cleanups(
        &self,
        conn: &mut sqlx::PgConnection,
        workspace: WorkspaceId,
        data_source: DataSourceId,
        external_id: &str,
    ) -> Result<usize, CoreError> {
        let pending = store::pending_index_cleanups(conn, workspace, data_source, external_id).await?;
        for cleanup in &pending {
            self.index
                .delete_document(&cleanup.collection, workspace, cleanup.document_key, cleanup.generation)
                .await?;
            store::finish_index_cleanup(conn, workspace, cleanup.id).await?;
            tracing::info!(
                workspace_id = %workspace,
                data_source_id = %data_source,
                document_key = %cleanup.document_key,
                waited_ms = cleanup.waited_ms,
                "index cleanup finished"
            );
        }
        Ok(pending.len())
    }
}

/// #323: the row and the version in one transaction: a write is published whole or not at all. Kept once the index
/// holds the chunks, so a write that failed half-way does not refuse an older one, nor its own retry (#288). #372: a
/// write that moves the document to this collection records, in the same transaction, the cleanup of the collection
/// it leaves, with its generation: from the commit on, no write of the document forgets those chunks. #507: the record
/// of the write goes with the publication.
async fn publish(
    conn: &mut sqlx::PgConnection,
    write: &DocumentWrite<'_>,
    version: Option<i64>,
    moved_from: Option<(&str, i64)>,
    generation: i64,
) -> Result<(), CoreError> {
    let mut tx = sqlx::Connection::begin(conn).await?;
    // #316: a data source removed since the write began takes nothing more; its removal waits for this one.
    if !store::hold_active_data_source(&mut tx, write.workspace, write.data_source).await? {
        return Err(CoreError::DataSourceNotFound);
    }
    store::write_document(&mut tx, write).await?;
    if let Some((collection, generation)) = moved_from {
        store::record_move_cleanup(&mut tx, write, collection, generation).await?;
    }
    if let Some(version) = version {
        store::record_document_version(&mut tx, write.workspace, write.data_source, write.external_id, version).await?;
    }
    store::finish_index_write(&mut tx, write, generation).await?;
    tx.commit().await?;
    Ok(())
}

/// #288: checked before any effect. `schemars(range)` only documents the limit; without this, a version below 1 was
/// indexed or removed first and then refused by the table's check, with a 500.
fn check_version(version: Option<i64>) -> Result<(), CoreError> {
    match version {
        Some(version) if version < 1 => Err(CoreError::InvalidRequest("version must be at least 1".to_string())),
        _ => Ok(()),
    }
}

/// #288: a write whose version is below the last one applied to the document arrived after a newer write of it, and
/// changes nothing. A write without a version is never superseded.
async fn superseded(
    conn: &mut sqlx::PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
    external_id: &str,
    version: Option<i64>,
) -> Result<bool, CoreError> {
    let Some(version) = version else {
        return Ok(false);
    };
    let last = store::document_version(conn, workspace, data_source, external_id).await?;
    Ok(last.is_some_and(|last| version < last))
}
