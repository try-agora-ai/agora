use std::collections::{HashMap, HashSet};

use tracing::{Instrument, field};
use uuid::Uuid;

use super::text::{check_length, revision, truncate};
use super::{Core, CoreError, RevisionOf};
use crate::contract::{RemoveDocumentRequest, RemoveDocumentResponse, UpsertDocumentRequest, UpsertDocumentResponse};
use crate::embedder::EmbedError;
use crate::ids::{DataSourceId, WorkspaceId};
use crate::index::{self, ChunkRow, vector_literal};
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
        if superseded(conn, workspace, data_source, &request.document_id, version).await? {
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

    /// ADR-0127: the row, its chunks and the version are published in one transaction, so a write that fails at any
    /// step leaves the document as the last write that succeeded left it: never a row without its chunks, nor chunks
    /// without their row. The embedder runs before the transaction, which holds no lock while it waits on the network.
    async fn write_document(
        &self,
        conn: &mut sqlx::PgConnection,
        request: UpsertDocumentRequest,
    ) -> Result<UpsertDocumentResponse, CoreError> {
        let (workspace, data_source, version) = (request.workspace_id, request.data_source_id, request.version);
        let (sections, text_bytes, truncated) = truncate(request.sections, self.max_text_bytes);
        let text_hash = revision(self.embedder.model(), &request.title, &sections, request.updated_at_ms);
        let existing = store::find_active_document(conn, workspace, data_source, &request.document_id).await?;
        let mut write = DocumentWrite {
            id: existing.as_ref().map_or_else(Uuid::now_v7, |doc| doc.id),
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
        };

        let mut missing_chunks = false;
        if let Some(doc) = existing.as_ref().filter(|doc| doc.text_hash == text_hash) {
            // The same text and date: nothing to split or embed, as long as the index has the revision's chunks. A
            // document published before the move from the former index has none until it is written again (ADR-0127).
            let chunk_count = u32::try_from(doc.chunk_count).unwrap_or(0);
            let indexed = self.index.count_chunks(conn, workspace, doc.id).await?;
            missing_chunks = indexed != i64::from(chunk_count);
            if !missing_chunks {
                write.chunk_count = chunk_count;
                publish(conn, &self.index, &write, version, None).await?;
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
        let mut vectors = match &existing {
            Some(doc) => self.index.vectors_by_chunk_hash(conn, workspace, doc.id).await?,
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
                vectors.insert(hash.clone(), vector_literal(&vector));
            }
        }
        tracing::Span::current().record("embedder_tokens", tokens);

        let mut rows = Vec::with_capacity(chunks.len());
        for (offset, (chunk, hash)) in chunks.into_iter().zip(hashes).enumerate() {
            let vector = vectors.get(&hash).cloned().ok_or(EmbedError::UnexpectedResponse)?;
            rows.push(ChunkRow {
                offset: u32::try_from(offset).unwrap_or(u32::MAX),
                chunk_hash: hash,
                text: chunk,
                vector,
            });
        }
        let chunk_count = u32::try_from(rows.len()).unwrap_or(u32::MAX);
        write.chunk_count = chunk_count;
        publish(conn, &self.index, &write, version, Some(&rows)).await?;
        if missing_chunks {
            let of = RevisionOf {
                workspace,
                data_source,
                document_key: write.id,
                version,
            };
            self.revision_repair(&of, "missing_chunks");
        }
        Ok(UpsertDocumentResponse {
            document_id: request.document_id.clone(),
            chunk_count,
            reused_chunks: u32::try_from(reused_chunks).unwrap_or(u32::MAX),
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
        let result = remove_in_order(&mut conn, request).await;
        let _ = sqlx::Connection::close(conn).await;
        result
    }
}

/// ADR-0127: the row is marked, its chunks deleted and the version kept in one transaction.
async fn remove_in_order(
    conn: &mut sqlx::PgConnection,
    request: RemoveDocumentRequest,
) -> Result<RemoveDocumentResponse, CoreError> {
    let (workspace, data_source) = (request.workspace_id, request.data_source_id);
    let external_id = request.document_id.as_str();
    if superseded(conn, workspace, data_source, external_id, request.version).await? {
        return Ok(RemoveDocumentResponse {
            removed: false,
            superseded: true,
        });
    }
    let mut tx = sqlx::Connection::begin(conn).await?;
    let removed = store::mark_document_removed(&mut tx, workspace, data_source, external_id).await?;
    if let Some(key) = removed {
        index::delete_document_chunks(&mut tx, workspace, key).await?;
    }
    // Kept even when there was no document: an older upsert that arrives after this removal stays out.
    if let Some(version) = request.version {
        store::record_document_version(&mut tx, workspace, data_source, external_id, version).await?;
    }
    tx.commit().await?;
    Ok(RemoveDocumentResponse {
        removed: removed.is_some(),
        superseded: false,
    })
}

/// ADR-0127: the row, its chunks (`None` keeps the ones it has, of the same revision) and the version in one
/// transaction: a write is published whole or not at all (#323). The version is kept with the write, so a write that
/// failed does not refuse an older one, nor its own retry (#288).
async fn publish(
    conn: &mut sqlx::PgConnection,
    index: &crate::index::ChunkIndex,
    write: &DocumentWrite<'_>,
    version: Option<i64>,
    chunks: Option<&[ChunkRow]>,
) -> Result<(), CoreError> {
    let mut tx = sqlx::Connection::begin(conn).await?;
    // #316: a data source removed since the write began takes nothing more; its removal waits for this one.
    if !store::hold_active_data_source(&mut tx, write.workspace, write.data_source).await? {
        return Err(CoreError::DataSourceNotFound);
    }
    store::write_document(&mut tx, write).await?;
    if let Some(chunks) = chunks {
        index
            .replace_chunks(&mut tx, write.workspace, write.data_source, write.id, chunks)
            .await?;
    }
    if let Some(version) = version {
        store::record_document_version(&mut tx, write.workspace, write.data_source, write.external_id, version).await?;
    }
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
