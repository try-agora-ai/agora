//! The Core's use cases. Each one takes the workspace from the request and passes it to every query and to the
//! index; the HTTP layer only validates, calls one of these and maps the result.

mod cursor;
mod data_sources;
mod documents;
mod extract;
mod nodes;
mod search;
mod sweep;
mod text;

pub use sweep::Sweep;

use std::fmt;
use std::sync::Arc;

use opentelemetry::KeyValue;
use opentelemetry::metrics::{Counter, Gauge, Histogram};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::config::Config;
use crate::embedder::{EmbedError, Embedder};
use crate::extract::ExtractError;
use crate::ids::{DataSourceId, WorkspaceId};
use crate::index::{ChunkIndex, IndexError};
use crate::split::{SplitError, Tokenizer};
use crate::store::{self, StoreError};

#[derive(Debug)]
pub enum CoreError {
    InvalidRequest(String),
    DataSourceNotFound,
    Extract(ExtractError),
    Store(StoreError),
    Index(IndexError),
    Embed(EmbedError),
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidRequest(detail) => write!(f, "invalid request: {detail}"),
            Self::DataSourceNotFound => write!(f, "data source not found"),
            Self::Extract(error) => write!(f, "{}", error.reason()),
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

/// The document a divergence or a repair of its revision is about (#323), with the version of the write that found it,
/// or the version the document has published when the search found it.
struct RevisionOf {
    workspace: WorkspaceId,
    data_source: DataSourceId,
    document_key: Uuid,
    version: Option<i64>,
}

/// Two files read at once: a 50 MB PDF can take a few hundred megabytes while its reader works.
const EXTRACTIONS_AT_ONCE: usize = 2;

pub struct Core {
    pool: PgPool,
    index: ChunkIndex,
    embedder: Arc<dyn Embedder>,
    tokenizer: Tokenizer,
    max_text_bytes: usize,
    max_table_rows: usize,
    search_duration: Histogram<f64>,
    extraction_failures: Counter<u64>,
    revision_divergences: Counter<u64>,
    revision_repairs: Counter<u64>,
    pending_cleanups: Gauge<u64>,
    oldest_pending_cleanup: Gauge<f64>,
    /// #507: what the sweep of the index took out, by kind.
    swept: Counter<u64>,
    /// #507: the writes recorded and not published, measured by each round of the sweep.
    recorded_writes: Gauge<u64>,
    /// Extractions running at once: each holds a file of up to 50 MB and what its reader makes of it.
    extractions: Arc<Semaphore>,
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
            config.qdrant_creation_wait,
        )?;
        index.ensure_collection().await?;
        store::dangerously_place_unplaced_documents(&pool, index.collection()).await?;
        let search_duration = opentelemetry::global::meter("agora-core")
            .f64_histogram("core.search.duration")
            .with_unit("ms")
            .with_description("Duration of a search, from the request to the chunks")
            .build();
        let extraction_failures = opentelemetry::global::meter("agora-core")
            .u64_counter("core.extract.failures")
            .with_description("Files whose text could not be extracted, by reason")
            .build();
        let revision_divergences = opentelemetry::global::meter("agora-core")
            .u64_counter("core.revision.divergences")
            .with_description("Documents whose chunks in the index are not of the revision the row published (#323)")
            .build();
        let revision_repairs = opentelemetry::global::meter("agora-core")
            .u64_counter("core.revision.repairs")
            .with_description("Writes that put back the published revision's chunks or removed the others (#323)")
            .build();
        let pending_cleanups = opentelemetry::global::meter("agora-core")
            .u64_gauge("core.index_cleanup.pending")
            .with_description("Removed documents whose chunks Qdrant has not confirmed deleted yet (#324)")
            .build();
        let oldest_pending_cleanup = opentelemetry::global::meter("agora-core")
            .f64_gauge("core.index_cleanup.oldest_age")
            .with_unit("s")
            .with_description("How long the oldest pending cleanup of a removed document has waited (#324)")
            .build();
        let swept = opentelemetry::global::meter("agora-core")
            .u64_counter("core.index_sweep.cleaned")
            .with_description("Recorded writes and pending cleanups the sweep of the index took out, by kind (#507)")
            .build();
        let recorded_writes = opentelemetry::global::meter("agora-core")
            .u64_gauge("core.index_write.pending")
            .with_description("Writes recorded before Qdrant and not published yet (#507)")
            .build();
        Ok(Self {
            pool,
            index,
            embedder,
            tokenizer: Tokenizer::cl100k(),
            max_text_bytes: config.max_document_text_bytes,
            max_table_rows: config.max_table_rows,
            search_duration,
            extraction_failures,
            revision_divergences,
            revision_repairs,
            pending_cleanups,
            oldest_pending_cleanup,
            swept,
            recorded_writes,
            extractions: Arc::new(Semaphore::new(EXTRACTIONS_AT_ONCE)),
        })
    }

    /// #323: the ids go to the log line, never to the metric's attributes; neither carries a text or a query.
    fn revision_divergence(&self, of: &RevisionOf, found_in: &'static str, chunks: u64) {
        self.revision_divergences.add(1, &[KeyValue::new("found_in", found_in)]);
        tracing::info!(
            workspace_id = %of.workspace,
            data_source_id = %of.data_source,
            document_key = %of.document_key,
            version = of.version,
            found_in,
            chunks,
            "chunks of an unpublished revision"
        );
    }

    /// `kind` is `missing_chunks` when the published revision lacked chunks in the index, and `stale_chunks` when
    /// another revision's were left from a write that failed.
    fn revision_repair(&self, of: &RevisionOf, kind: &'static str) {
        self.revision_repairs.add(1, &[KeyValue::new("kind", kind)]);
        tracing::info!(
            workspace_id = %of.workspace,
            data_source_id = %of.data_source,
            document_key = %of.document_key,
            version = of.version,
            kind,
            "revision repaired in the index"
        );
    }

    /// #324: measured when a removal marks a document or a cleanup ends, finished or failed; between two, the age is
    /// the one measured last.
    async fn measure_pending_cleanups(&self) {
        match store::dangerously_pending_index_cleanups(&self.pool).await {
            Ok((pending, oldest_age)) => {
                self.pending_cleanups.record(u64::try_from(pending).unwrap_or(0), &[]);
                self.oldest_pending_cleanup.record(oldest_age, &[]);
            }
            Err(error) => tracing::warn!(error = %CoreError::from(error), "pending cleanups not measured"),
        }
    }

    pub fn collection(&self) -> &str {
        self.index.collection()
    }

    pub async fn health(&self) -> Result<(), CoreError> {
        sqlx::query("SELECT 1").execute(&self.pool).await?;
        self.index.health().await?;
        Ok(())
    }
}
