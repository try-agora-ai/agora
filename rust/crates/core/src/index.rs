//! The chunk index, in the Core's own Postgres with pgvector (ADR-0128): the chunks of each document's published
//! revision, with their vectors, in the table `chunk`. Every read takes the workspace; the search takes only a
//! `SearchFilter`, and runs the filter inside the same query that orders by distance.

use std::collections::HashMap;
use std::fmt::Write as _;

use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::contract::DataSourceKind;
use crate::filter::SearchFilter;
use crate::ids::{DataSourceId, WorkspaceId};
use crate::store::{StoreError, kind_from_column};

/// Chunks per insert: each carries its vector as text, about 15 kB for 1536 dimensions.
const CHUNKS_PER_INSERT: usize = 256;
/// Set on every connection of the pool (`service::Core::start`). pgvector 0.8: the HNSW scan goes on past its candidate
/// list while the filter leaves fewer than the search's limit, in the order of distance, so a filter that keeps few
/// chunks still gets the nearest ones it keeps; and the candidate list is 100 instead of 40, for the recall the former
/// index had. A connection-wide setting, not one per search: a transaction around each search cost three round trips.
pub const SESSION_SETTINGS: &str = "SET hnsw.iterative_scan = strict_order; SET hnsw.ef_search = 100";

/// The oldest `vector` the Core starts on (#1128): staging and production run the Railway template's Postgres image,
/// whose pgvector version the template chooses, so the start-up checks it instead of the image being pinned. The
/// iterative scan of `SESSION_SETTINGS` came in 0.8.0; 0.8.6 is the version the tests run against (`compose.yaml`).
pub const MIN_VECTOR_VERSION: [u32; 3] = [0, 8, 6];

/// Refuses a Postgres that does not offer `vector` at `MIN_VECTOR_VERSION` or newer, and a database whose installed
/// `vector` is older than it. Runs before the migrations, which would create the extension at that version.
pub async fn check_vector_version(pool: &PgPool) -> Result<(), String> {
    let (installed, available): (Option<String>, Option<String>) = sqlx::query_as(
        "SELECT (SELECT extversion FROM pg_extension WHERE extname = 'vector'), \
                (SELECT default_version FROM pg_available_extensions WHERE name = 'vector')",
    )
    .fetch_one(pool)
    .await
    .map_err(|error| format!("reading the version of the vector extension: {error}"))?;
    vector_version_problem(installed.as_deref(), available.as_deref()).map_or(Ok(()), Err)
}

/// Why the `vector` extension does not do; `None` when it does. The Postgres must offer one at least the minimum even
/// when the database already records it: a volume keeps its `pg_extension` row after an image without the library
/// replaces the one that had it. And the version installed in the database, when there is one, must be at least the
/// minimum too: a newer image does not update it.
fn vector_version_problem(installed: Option<&str>, available: Option<&str>) -> Option<String> {
    let minimum = MIN_VECTOR_VERSION.map(|part| part.to_string()).join(".");
    match (installed, available) {
        (_, None) => Some(format!(
            "the Postgres does not offer the vector extension: use an image with pgvector {minimum} or newer"
        )),
        (_, Some(version)) if !at_least_minimum(version) => Some(format!(
            "the Postgres offers the vector extension {version}, below the minimum {minimum}: use an image with \
             pgvector {minimum} or newer"
        )),
        (Some(version), Some(_)) if !at_least_minimum(version) => Some(format!(
            "the vector extension of the database is {version}, below the minimum {minimum}: run ALTER EXTENSION \
             vector UPDATE"
        )),
        _ => None,
    }
}

/// `0.8.7` and `0.10.0` are at least `0.8.6`; a version that does not read as numbers is not.
fn at_least_minimum(version: &str) -> bool {
    let parts: Result<Vec<u32>, _> = version.split('.').map(str::parse).collect();
    parts.is_ok_and(|parts| parts.as_slice() >= MIN_VECTOR_VERSION.as_slice())
}

/// A chunk of a document, with its vector.
pub struct ChunkRow {
    pub offset: u32,
    pub chunk_hash: String,
    pub text: String,
    /// The vector as pgvector reads it (`[0.1,0.2,…]`): written as read, never parsed (`vector_literal`).
    pub vector: String,
}

/// A chunk the search found, with what its document's row said in the same snapshot that matched the filter.
pub struct IndexHit {
    pub data_source: DataSourceId,
    pub chunk_offset: u32,
    pub text: String,
    pub score: f32,
    pub document_id: String,
    pub title: String,
    pub source_url: Option<String>,
    pub source_kind: DataSourceKind,
    /// #319: when the document last changed at its source, in milliseconds since the Unix epoch.
    pub updated_at_ms: i64,
    /// #319: the titles of its active ancestors in the data source, the root first.
    pub path: Vec<String>,
    /// #307: the ids it descends from, itself first, as written: what a slice's `descends_from` matches.
    pub parents: Vec<String>,
}

#[derive(sqlx::FromRow)]
struct HitRecord {
    workspace_id: Uuid,
    data_source_id: Uuid,
    chunk_offset: i32,
    text: String,
    score: f32,
    external_id: String,
    title: String,
    source_url: Option<String>,
    kind: String,
    updated_at_ms: i64,
    path: Vec<String>,
    parents: Vec<String>,
}

#[derive(Debug)]
pub enum SearchError {
    Store(StoreError),
    /// A chunk of another workspace came back: the filter in the query is broken, and the search fails.
    OutsideWorkspace,
}

impl From<StoreError> for SearchError {
    fn from(error: StoreError) -> Self {
        Self::Store(error)
    }
}

/// The vector in pgvector's text form. Rust writes the shortest decimal that reads back as the same `f32`, so the
/// vector stored is the one the embedder gave.
pub fn vector_literal(vector: &[f32]) -> String {
    let mut text = String::with_capacity(vector.len() * 12 + 2);
    text.push('[');
    for (i, value) in vector.iter().enumerate() {
        if i > 0 {
            text.push(',');
        }
        let _ = write!(text, "{value}");
    }
    text.push(']');
    text
}

pub struct ChunkIndex {
    model: String,
    search_sql: String,
}

impl ChunkIndex {
    /// The index of the embedder's model: only its vectors are read and compared.
    pub fn new(model: &str, dimensions: u64) -> Self {
        Self {
            model: model.to_string(),
            search_sql: Self::search_sql(model, dimensions),
        }
    }

    /// The search, with the model as a literal and the dimension in the casts: the index of each model is partial on
    /// its name and built over the cast (migration `0007_chunk`), and Postgres only uses a partial index when the
    /// query's condition implies it at planning time, which a parameter does not in a generic plan. The model is the
    /// embedder's own constant; its quotes are doubled all the same.
    ///
    /// The filter (`SearchFilter`, ADR-0042): the workspace, then one of the slices (a data source, and, if given, a
    /// node in the document's `parents`), then the cut by time, on the date the row published (#319). The document
    /// and its data source must be active (ADR-0024, #316).
    ///
    /// The text is read only for the nearest `limit`, outside the ordering: when the planner orders every chunk of the
    /// workspace exactly, carrying each one's text through the sort halved the speed (measured in #1073). The
    /// document's title, place and date come from the row that matched the filter, in the same statement: read apart,
    /// a write between the two reads could pair a chunk found inside the filter with the row's new place outside it.
    /// #319: `path` is the titles of the document's active ancestors (`parents` holds them nearest first, after the
    /// document itself), the root first.
    fn search_sql(model: &str, dimensions: u64) -> String {
        let model = model.replace('\'', "''");
        let distance = format!("c.embedding::vector({dimensions}) <=> $1::vector({dimensions})");
        format!(
            "SELECT top.workspace_id, top.data_source_id, top.chunk_offset, t.text, (1 - top.distance)::real AS score,
                    top.external_id, top.title, top.source_url, top.kind, top.updated_at_ms, top.parents,
                    ARRAY(SELECT a.title
                          FROM unnest(top.parents[2:]) WITH ORDINALITY AS p(id, n)
                          JOIN document a ON a.workspace_id = top.workspace_id AND a.data_source_id = top.data_source_id
                                         AND a.external_id = p.id AND a.status = 'active'
                          ORDER BY p.n DESC) AS path
             FROM (
               SELECT c.id, c.workspace_id, c.data_source_id, c.chunk_offset, {distance} AS distance,
                      d.external_id, d.title, d.source_url, s.kind, d.parents,
                      (extract(epoch FROM d.source_updated_at) * 1000)::bigint AS updated_at_ms
               FROM chunk c
               JOIN document d ON d.id = c.document_id AND d.workspace_id = c.workspace_id AND d.status = 'active'
               JOIN data_source s ON s.id = c.data_source_id AND s.workspace_id = c.workspace_id
                                 AND s.status = 'active'
               WHERE c.workspace_id = $2 AND c.model = '{model}'
                 AND EXISTS (
                   SELECT 1 FROM jsonb_to_recordset($3::jsonb) AS f(data_source_id uuid, descends_from text[])
                   WHERE f.data_source_id = c.data_source_id
                     AND (f.descends_from IS NULL OR d.parents && f.descends_from))
                 AND ($4::bigint IS NULL OR d.source_updated_at > to_timestamp($4::double precision / 1000))
               ORDER BY {distance}
               LIMIT $5
             ) top
             JOIN chunk t ON t.id = top.id
             ORDER BY top.distance, top.id"
        )
    }

    /// The vectors the document already has, by the hash of each chunk's text (Dust's cache by chunk), of this model.
    pub async fn vectors_by_chunk_hash(
        &self,
        conn: &mut PgConnection,
        workspace: WorkspaceId,
        document_key: Uuid,
    ) -> Result<HashMap<String, String>, StoreError> {
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT DISTINCT ON (chunk_hash) chunk_hash, embedding::text FROM chunk
             WHERE workspace_id = $1 AND document_id = $2 AND model = $3",
        )
        .bind(workspace.uuid())
        .bind(document_key)
        .bind(&self.model)
        .fetch_all(conn)
        .await?;
        Ok(rows.into_iter().collect())
    }

    /// How many chunks of this model the document has: the published revision's, or none.
    pub async fn count_chunks(
        &self,
        conn: &mut PgConnection,
        workspace: WorkspaceId,
        document_key: Uuid,
    ) -> Result<i64, StoreError> {
        sqlx::query_scalar("SELECT count(*) FROM chunk WHERE workspace_id = $1 AND document_id = $2 AND model = $3")
            .bind(workspace.uuid())
            .bind(document_key)
            .bind(&self.model)
            .fetch_one(conn)
            .await
    }

    /// Replaces every chunk of the document, of any model, with `chunks`. In the transaction that publishes the row:
    /// the row and its chunks change together or not at all.
    pub async fn replace_chunks(
        &self,
        tx: &mut PgConnection,
        workspace: WorkspaceId,
        data_source: DataSourceId,
        document_key: Uuid,
        chunks: &[ChunkRow],
    ) -> Result<(), StoreError> {
        delete_document_chunks(tx, workspace, document_key).await?;
        for batch in chunks.chunks(CHUNKS_PER_INSERT) {
            let offsets: Vec<i32> = batch
                .iter()
                .map(|c| i32::try_from(c.offset).unwrap_or(i32::MAX))
                .collect();
            let hashes: Vec<&str> = batch.iter().map(|c| c.chunk_hash.as_str()).collect();
            let texts: Vec<&str> = batch.iter().map(|c| c.text.as_str()).collect();
            let vectors: Vec<&str> = batch.iter().map(|c| c.vector.as_str()).collect();
            sqlx::query(
                "INSERT INTO chunk (id, workspace_id, data_source_id, document_id, chunk_offset, chunk_hash, text, model,
                                    embedding)
                 SELECT uuidv7(), $1, $2, $3, u.chunk_offset, u.chunk_hash, u.text, $4, u.embedding::vector
                 FROM unnest($5::int[], $6::text[], $7::text[], $8::text[]) AS u(chunk_offset, chunk_hash, text, embedding)",
            )
            .bind(workspace.uuid())
            .bind(data_source.uuid())
            .bind(document_key)
            .bind(&self.model)
            .bind(&offsets)
            .bind(&hashes)
            .bind(&texts)
            .bind(&vectors)
            .execute(&mut *tx)
            .await?;
        }
        Ok(())
    }

    /// The nearest `limit` chunks inside the filter, by score. There is no search without a filter.
    pub async fn search(
        &self,
        pool: &PgPool,
        filter: &SearchFilter,
        vector: &[f32],
        limit: u32,
    ) -> Result<Vec<IndexHit>, SearchError> {
        let records: Vec<HitRecord> = sqlx::query_as(&self.search_sql)
            .bind(vector_literal(vector))
            .bind(filter.workspace().uuid())
            .bind(filter.slices_json())
            .bind(filter.updated_after_ms())
            .bind(i64::from(limit))
            .fetch_all(pool)
            .await?;
        let mut hits = Vec::with_capacity(records.len());
        for record in records {
            // The query already requires the workspace; a chunk of another one here is a bug, and fails the search.
            if record.workspace_id != filter.workspace().uuid() {
                return Err(SearchError::OutsideWorkspace);
            }
            hits.push(IndexHit {
                data_source: DataSourceId::from_uuid(record.data_source_id),
                chunk_offset: u32::try_from(record.chunk_offset).unwrap_or(0),
                text: record.text,
                score: record.score,
                document_id: record.external_id,
                title: record.title,
                source_url: record.source_url,
                source_kind: kind_from_column(&record.kind)?,
                updated_at_ms: record.updated_at_ms,
                path: record.path,
                parents: record.parents,
            });
        }
        Ok(hits)
    }
}

/// Every chunk of the document: when it is removed, in the transaction that marks it (ADR-0024).
pub async fn delete_document_chunks(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    document_key: Uuid,
) -> Result<(), StoreError> {
    sqlx::query("DELETE FROM chunk WHERE workspace_id = $1 AND document_id = $2")
        .bind(workspace.uuid())
        .bind(document_key)
        .execute(conn)
        .await?;
    Ok(())
}

/// #316: every chunk of a removed data source, in the transaction that marks it.
pub async fn delete_data_source_chunks(
    conn: &mut PgConnection,
    workspace: WorkspaceId,
    data_source: DataSourceId,
) -> Result<u64, StoreError> {
    Ok(
        sqlx::query("DELETE FROM chunk WHERE workspace_id = $1 AND data_source_id = $2")
            .bind(workspace.uuid())
            .bind(data_source.uuid())
            .execute(conn)
            .await?
            .rows_affected(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    // fails if: the start-up accepts a `vector` older than the minimum, installed or offered, or one the image no
    // longer offers while the database still records it; or refuses one at or above it, compared as text (`0.10.0`
    // before `0.8.6`) or by its first parts only (#1128)
    #[test]
    fn the_vector_version_is_refused_only_below_the_minimum() {
        let cases: [(Option<&str>, Option<&str>, bool); 13] = [
            (Some("0.8.6"), Some("0.8.6"), true),
            (Some("0.8.7"), Some("0.8.7"), true),
            (Some("0.10.0"), Some("0.10.0"), true),
            (Some("0.8.6"), Some("1.0"), true),
            (Some("1.0"), None, false),
            (Some("0.8.7"), Some("0.8.5"), false),
            (Some("0.8.5"), Some("0.8.7"), false),
            (Some("0.8"), Some("0.8.7"), false),
            (Some("0.7.4"), Some("0.8.6"), false),
            (Some("0.8.7-dev"), Some("0.8.7"), false),
            (None, Some("0.8.7"), true),
            (None, Some("0.8.0"), false),
            (None, None, false),
        ];
        let accepted: Vec<bool> = cases
            .iter()
            .map(|(installed, available, _)| vector_version_problem(*installed, *available).is_none())
            .collect();
        assert_eq!(accepted, cases.map(|(_, _, accepted)| accepted).to_vec());
    }

    // fails if: a vector is written with a precision that changes it, or in a form pgvector does not read
    #[test]
    fn a_vector_is_written_as_pgvector_reads_it_without_losing_precision() {
        let vector = [0.1_f32, -0.000_000_123_4, 1.0, 0.333_333_34];
        let literal = vector_literal(&vector);
        assert!(literal.starts_with('[') && literal.ends_with(']'));
        let read: Vec<f32> = literal[1..literal.len() - 1]
            .split(',')
            .map(|v| v.parse().unwrap())
            .collect();
        assert_eq!(read, vector);
    }

    // fails if: the search leaves the workspace or the slices out of the query, or names the model as a parameter, which
    // keeps Postgres from using the model's partial index
    #[test]
    fn the_search_requires_the_workspace_and_the_slices_and_names_the_model() {
        let sql = ChunkIndex::search_sql("text-embedding-3-small", 1536);
        assert!(sql.contains("c.workspace_id = $2"));
        assert!(sql.contains("jsonb_to_recordset($3::jsonb)"));
        assert!(sql.contains("c.model = 'text-embedding-3-small'"));
        assert!(sql.contains("ORDER BY c.embedding::vector(1536) <=> $1::vector(1536)"));
        assert!(ChunkIndex::search_sql("it's", 3).contains("c.model = 'it''s'"));
    }
}
