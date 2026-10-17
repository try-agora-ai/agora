//! The Core's use cases. Each one takes the workspace from the request and passes it to every query and to the
//! index; the HTTP layer only validates, calls one of these and maps the result.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::Arc;
use std::time::Instant;

use opentelemetry::KeyValue;
use opentelemetry::metrics::Histogram;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use tracing::{Instrument, field};
use uuid::Uuid;

use crate::config::Config;
use crate::contract::{
    ChunkHit, CreateDataSourceRequest, DataSourceResponse, ListNodesRequest, ListNodesResponse, Node,
    RemoveDocumentRequest, RemoveDocumentResponse, SearchRequest, Section, UpsertDocumentRequest,
    UpsertDocumentResponse,
};
use crate::embedder::{EmbedError, Embedder};
use crate::filter::SearchFilter;
use crate::index::{ChunkIndex, ChunkPoint, DocumentPayload, IndexError};
use crate::split::{self, CHUNK_TOKENS, SplitError, Tokenizer};
use crate::store::{self, DocumentWrite, StoreError};

/// Texts per call to the embedder, as in Dust: 128 chunks of 512 tokens stay far below OpenAI's limit per request.
const TEXTS_PER_EMBEDDING: usize = 128;
const DEFAULT_NODE_LIMIT: u32 = 200;

#[derive(Debug)]
pub enum CoreError {
    InvalidRequest(String),
    DataSourceNotFound,
    Store(StoreError),
    Index(IndexError),
    Embed(EmbedError),
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidRequest(detail) => write!(f, "invalid request: {detail}"),
            Self::DataSourceNotFound => write!(f, "data source not found"),
            Self::Store(error) => write!(f, "postgres: {}", store_error_kind(error)),
            Self::Index(error) => write!(f, "{error}"),
            Self::Embed(error) => write!(f, "{error}"),
        }
    }
}

/// The kind of a database error, never its message: a constraint message can quote the values of the row.
fn store_error_kind(error: &StoreError) -> String {
    match error {
        sqlx::Error::Database(db) => format!("database error {}", db.code().unwrap_or_default()),
        sqlx::Error::PoolTimedOut => "pool timed out".to_string(),
        sqlx::Error::RowNotFound => "row not found".to_string(),
        _ => "request failed".to_string(),
    }
}

impl From<StoreError> for CoreError {
    fn from(error: StoreError) -> Self {
        Self::Store(error)
    }
}

impl From<IndexError> for CoreError {
    fn from(error: IndexError) -> Self {
        Self::Index(error)
    }
}

impl From<EmbedError> for CoreError {
    fn from(error: EmbedError) -> Self {
        Self::Embed(error)
    }
}

impl From<SplitError> for CoreError {
    fn from(error: SplitError) -> Self {
        Self::InvalidRequest(match error {
            SplitError::PrefixesTooLong => "the prefixes of a section take more than half of a chunk".to_string(),
            SplitError::Undecodable => "the text could not be split into tokens".to_string(),
        })
    }
}

pub struct Core {
    pool: PgPool,
    index: ChunkIndex,
    embedder: Arc<dyn Embedder>,
    tokenizer: Tokenizer,
    max_text_bytes: usize,
    search_duration: Histogram<f64>,
}

impl Core {
    /// Connects to Postgres and Qdrant, applies the migrations and creates the collection of the embedder's model.
    pub async fn start(config: &Config, embedder: Arc<dyn Embedder>) -> Result<Self, Box<dyn std::error::Error>> {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .connect(&config.database_url)
            .await?;
        // sqlx applies each file in its own transaction, under an advisory lock: two replicas starting at once is safe.
        sqlx::migrate!("./migrations").run(&pool).await?;
        let collection = format!("{}_{}", config.collection_prefix, embedder.model());
        let index = ChunkIndex::connect(
            &config.qdrant_url,
            config.qdrant_api_key.as_deref(),
            collection,
            embedder.dimensions(),
        )?;
        index.ensure_collection().await?;
        let search_duration = opentelemetry::global::meter("agora-core")
            .f64_histogram("core.search.duration")
            .with_unit("ms")
            .with_description("Duration of a search, from the request to the chunks")
            .build();
        Ok(Self {
            pool,
            index,
            embedder,
            tokenizer: Tokenizer::cl100k(),
            max_text_bytes: config.max_document_text_bytes,
            search_duration,
        })
    }

    pub fn collection(&self) -> &str {
        self.index.collection()
    }

    pub async fn health(&self) -> Result<(), CoreError> {
        sqlx::query("SELECT 1").execute(&self.pool).await?;
        self.index.health().await?;
        Ok(())
    }

    pub async fn create_data_source(&self, request: CreateDataSourceRequest) -> Result<DataSourceResponse, CoreError> {
        check_length("external_id", &request.external_id, 1, 256)?;
        check_length("name", &request.name, 1, 256)?;
        let (row, created) = store::create_data_source(
            &self.pool,
            request.workspace_id,
            &request.external_id,
            &request.name,
            request.kind,
        )
        .await?;
        Ok(DataSourceResponse {
            data_source_id: row.id,
            external_id: row.external_id,
            name: row.name,
            kind: row.kind,
            created,
        })
    }

    pub async fn upsert_document(&self, request: UpsertDocumentRequest) -> Result<UpsertDocumentResponse, CoreError> {
        let span = tracing::info_span!(
            "core.upsert",
            chunk_count = field::Empty,
            reused_chunks = field::Empty,
            embedded_chunks = field::Empty,
            truncated = field::Empty,
            embedder_tokens = field::Empty,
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
        let result = self.write_document(&mut conn, request).await;
        // Closing the connection releases the lock, on success and on failure alike.
        let _ = sqlx::Connection::close(conn).await;
        result
    }

    async fn write_document(
        &self,
        conn: &mut sqlx::PgConnection,
        request: UpsertDocumentRequest,
    ) -> Result<UpsertDocumentResponse, CoreError> {
        let (workspace, data_source) = (request.workspace_id, request.data_source_id);
        let (sections, text_bytes, truncated) = truncate(request.sections, self.max_text_bytes);
        let text_hash = text_hash(self.embedder.model(), &request.title, &sections);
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

        if let Some(doc) = existing.as_ref().filter(|doc| doc.text_hash == text_hash) {
            // The same text: nothing to split or embed. The parents are written to the index even when the row has
            // them already: a move whose row write failed left them changed in Qdrant only, and this write undoes it.
            self.index.set_parents(workspace, doc.id, &request.parents).await?;
            let chunk_count = u32::try_from(doc.chunk_count).unwrap_or(0);
            write.chunk_count = chunk_count;
            store::write_document(conn, &write).await?;
            tracing::Span::current().record("embedder_tokens", 0);
            return Ok(UpsertDocumentResponse {
                document_id: request.document_id.clone(),
                chunk_count,
                reused_chunks: chunk_count,
                embedded_chunks: 0,
                truncated,
                text_bytes,
            });
        }

        let tree = split::document_tree(&request.title, &sections);
        let chunks = split::split(&self.tokenizer, CHUNK_TOKENS, &tree)?;
        let hashes: Vec<String> = chunks
            .iter()
            .map(|chunk| blake3::hash(chunk.as_bytes()).to_hex().to_string())
            .collect();

        // Chunks already embedded for this document keep their vector (Dust's cache by the hash of the chunk's text).
        let mut vectors = match &existing {
            Some(doc) => self.index.vectors_by_chunk_hash(workspace, doc.id).await?,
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
        };
        // Qdrant first: until the row says this revision, a search shows the chunks of the row it reads (or none).
        self.index.replace_document(&payload, points).await?;
        write.chunk_count = chunk_count;
        store::write_document(conn, &write).await?;
        let reused_chunks = u32::try_from(reused_chunks).unwrap_or(u32::MAX);
        Ok(UpsertDocumentResponse {
            document_id: request.document_id.clone(),
            chunk_count,
            reused_chunks,
            embedded_chunks: u32::try_from(missing.len()).unwrap_or(u32::MAX),
            truncated,
            text_bytes,
        })
    }

    pub async fn remove_document(&self, request: RemoveDocumentRequest) -> Result<RemoveDocumentResponse, CoreError> {
        let removed = store::mark_document_removed(
            &self.pool,
            request.workspace_id,
            request.data_source_id,
            &request.document_id,
        )
        .await?;
        // Postgres first: from here on the search drops the document's chunks, even if Qdrant fails below.
        if let Some(key) = removed {
            self.index.delete_document(request.workspace_id, key).await?;
        }
        Ok(RemoveDocumentResponse {
            removed: removed.is_some(),
        })
    }

    pub async fn list_nodes(&self, request: ListNodesRequest) -> Result<ListNodesResponse, CoreError> {
        let limit = request.limit.unwrap_or(DEFAULT_NODE_LIMIT);
        if !(1..=1000).contains(&limit) {
            return Err(CoreError::InvalidRequest(
                "limit must be between 1 and 1000".to_string(),
            ));
        }
        let after = match &request.cursor {
            None => None,
            Some(cursor) => Some(
                decode_cursor(cursor).ok_or_else(|| CoreError::InvalidRequest("cursor is not valid".to_string()))?,
            ),
        };
        if store::find_data_source(&self.pool, request.workspace_id, request.data_source_id)
            .await?
            .is_none()
        {
            return Err(CoreError::DataSourceNotFound);
        }
        let rows = store::list_children(
            &self.pool,
            request.workspace_id,
            request.data_source_id,
            request.parent_id.as_deref(),
            after.as_ref().map(|(title, id)| (title.as_str(), id.as_str())),
            limit + 1,
        )
        .await?;
        let more = rows.len() > limit as usize;
        let nodes: Vec<Node> = rows
            .into_iter()
            .take(limit as usize)
            .map(|row| Node {
                node_id: row.external_id,
                title: row.title,
                kind: row.kind,
                has_children: row.has_children,
            })
            .collect();
        let next_cursor = if more {
            nodes.last().map(|last| encode_cursor(&last.title, &last.node_id))
        } else {
            None
        };
        Ok(ListNodesResponse { nodes, next_cursor })
    }

    /// The search takes a `SearchFilter`, which only exists non-empty; the index has no search without one.
    pub async fn search(&self, query: &SearchRequest, filter: SearchFilter) -> Result<Vec<ChunkHit>, CoreError> {
        let started = Instant::now();
        let span = tracing::info_span!(
            "core.search",
            top_k = query.top_k,
            slices = filter.slice_count(),
            chunk_count = field::Empty,
            embedder_tokens = field::Empty,
        );
        let result = self.search_inside(query, &filter).instrument(span.clone()).await;
        let outcome = if result.is_ok() { "ok" } else { "error" };
        self.search_duration.record(
            started.elapsed().as_secs_f64() * 1000.0,
            &[KeyValue::new("outcome", outcome)],
        );
        if let Ok(hits) = &result {
            span.record("chunk_count", hits.len());
        }
        result
    }

    async fn search_inside(&self, query: &SearchRequest, filter: &SearchFilter) -> Result<Vec<ChunkHit>, CoreError> {
        check_length("query", &query.query, 1, 8192)?;
        if !(1..=100).contains(&query.top_k) || filter.slice_count() > 256 {
            return Err(CoreError::InvalidRequest(
                "top_k must be between 1 and 100, with at most 256 slices".to_string(),
            ));
        }
        let embeddings = self.embedder.embed(std::slice::from_ref(&query.query)).await?;
        tracing::Span::current().record("embedder_tokens", embeddings.tokens);
        let vector = embeddings
            .vectors
            .into_iter()
            .next()
            .ok_or(EmbedError::UnexpectedResponse)?;
        let hits = self.index.search(filter, vector, u64::from(query.top_k)).await?;
        let keys: Vec<Uuid> = hits.iter().map(|hit| hit.document_key).collect();
        let documents = store::active_documents(&self.pool, filter.workspace(), &keys).await?;
        Ok(hits
            .into_iter()
            .filter_map(|hit| {
                let document = documents.get(&hit.document_key)?;
                Some(ChunkHit {
                    text: hit.text,
                    score: hit.score,
                    document_id: document.external_id.clone(),
                    data_source_id: hit.data_source,
                    title: document.title.clone(),
                    source_url: document.source_url.clone(),
                    source_kind: document.source_kind,
                    chunk_offset: hit.chunk_offset,
                })
            })
            .collect())
    }
}

fn check_length(name: &str, value: &str, min: usize, max: usize) -> Result<(), CoreError> {
    let length = value.chars().count();
    if length < min || length > max {
        return Err(CoreError::InvalidRequest(format!(
            "{name} must have between {min} and {max} characters"
        )));
    }
    Ok(())
}

/// Keeps at most `max_bytes` bytes of the sections' text, in reading order, cutting at a character boundary. Returns
/// the sections kept, the bytes kept and whether anything was cut.
pub fn truncate(sections: Vec<Section>, max_bytes: usize) -> (Vec<Section>, u64, bool) {
    let mut left = max_bytes;
    let mut kept = Vec::with_capacity(sections.len());
    let mut truncated = false;
    for mut section in sections {
        if truncated {
            break;
        }
        for text in [&mut section.prefix, &mut section.content] {
            if let Some(value) = text.as_mut() {
                if truncated {
                    *text = None;
                } else if value.len() > left {
                    value.truncate(char_boundary_at_or_before(value, left));
                    left -= value.len();
                    truncated = true;
                } else {
                    left -= value.len();
                }
            }
        }
        kept.push(section);
    }
    let bytes = (max_bytes - left) as u64;
    (kept, bytes, truncated)
}

fn char_boundary_at_or_before(text: &str, index: usize) -> usize {
    let mut index = index.min(text.len());
    while !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

/// What the index holds of a document: the embedding model, the title and the sections, each part length-prefixed so
/// that moving text from one part to the next changes the hash. The model is part of it because each model has its own
/// collection: after a change of model, the same text has no chunks in the new one and must be embedded again.
fn text_hash(model: &str, title: &str, sections: &[Section]) -> String {
    let mut hasher = blake3::Hasher::new();
    let mut part = |text: &str| {
        hasher.update(&(text.len() as u64).to_le_bytes());
        hasher.update(text.as_bytes());
    };
    part(model);
    part(title);
    for section in sections {
        part(&section.level.to_string());
        part(section.prefix.as_deref().unwrap_or("\u{0}"));
        part(section.content.as_deref().unwrap_or("\u{0}"));
    }
    hasher.finalize().to_hex().to_string()
}

/// The page cursor: the (title, id) of the last node, as hex of a JSON pair, opaque to callers.
fn encode_cursor(title: &str, id: &str) -> String {
    let json = serde_json::to_string(&(title, id)).unwrap_or_default();
    json.bytes().map(|b| format!("{b:02x}")).collect()
}

fn decode_cursor(cursor: &str) -> Option<(String, String)> {
    if !cursor.len().is_multiple_of(2) {
        return None;
    }
    let bytes: Option<Vec<u8>> = (0..cursor.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(cursor.get(i..i + 2)?, 16).ok())
        .collect();
    serde_json::from_slice(&bytes?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn section(content: &str) -> Section {
        Section {
            level: 0,
            prefix: None,
            content: Some(content.to_string()),
        }
    }

    // fails if: the cut lands inside a multi-byte character, or text after the cut is kept
    #[test]
    fn the_text_is_cut_at_the_limit_on_a_character_boundary() {
        let (kept, bytes, truncated) = truncate(vec![section("abcé"), section("after the cut")], 4);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].content.as_deref(), Some("abc"));
        assert_eq!(bytes, 3);
        assert!(truncated);
    }

    // fails if: a text within the limit is reported as cut, or loses a section
    #[test]
    fn a_text_within_the_limit_is_kept_whole() {
        let (kept, bytes, truncated) = truncate(vec![section("abc"), section("de")], 5);
        assert_eq!(
            kept.iter()
                .map(|s| s.content.as_deref().unwrap_or(""))
                .collect::<Vec<_>>(),
            vec!["abc", "de"]
        );
        assert_eq!(bytes, 5);
        assert!(!truncated);
    }

    #[test]
    fn a_cursor_round_trips_and_garbage_is_refused() {
        let cursor = encode_cursor("Título", "page-1");
        assert_eq!(
            decode_cursor(&cursor),
            Some(("Título".to_string(), "page-1".to_string()))
        );
        assert_eq!(decode_cursor("zz"), None);
    }
}
