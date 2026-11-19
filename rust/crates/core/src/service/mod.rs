//! The Core's use cases. Each one takes the workspace from the request and passes it to every query and to the
//! index; the HTTP layer only validates, calls one of these and maps the result.

mod cursor;
mod data_sources;
mod documents;
mod extract;
mod nodes;
mod search;
mod text;

use std::fmt;
use std::sync::Arc;

use opentelemetry::KeyValue;
use opentelemetry::metrics::{Counter, Histogram};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::config::Config;
use crate::embedder::{EmbedError, Embedder};
use crate::extract::ExtractError;
use crate::ids::{DataSourceId, WorkspaceId};
use crate::index::{ChunkIndex, SearchError};
use crate::split::{SplitError, Tokenizer};
use crate::store::StoreError;

#[derive(Debug)]
pub enum CoreError {
    InvalidRequest(String),
    DataSourceNotFound,
    Extract(ExtractError),
    Store(StoreError),
    /// A chunk of another workspace came back from the search: the filter is broken (ADR-0042).
    OutsideWorkspace,
    Embed(EmbedError),
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidRequest(detail) => write!(f, "invalid request: {detail}"),
            Self::DataSourceNotFound => write!(f, "data source not found"),
            Self::Extract(error) => write!(f, "{}", error.reason()),
            Self::Store(error) => write!(f, "postgres: {}", store_error_kind(error)),
            Self::OutsideWorkspace => write!(f, "a chunk outside the filter's workspace"),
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

impl From<SearchError> for CoreError {
    fn from(error: SearchError) -> Self {
        match error {
            SearchError::Store(error) => Self::Store(error),
            SearchError::OutsideWorkspace => Self::OutsideWorkspace,
        }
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

/// The document whose published revision lacked its chunks and was indexed again (ADR-0128), with the version of the
/// write that did it.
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
    revision_repairs: Counter<u64>,
    /// Extractions running at once: each holds a file of up to 50 MB and what its reader makes of it.
    extractions: Arc<Semaphore>,
}

impl Core {
    /// Connects to Postgres, refuses a `vector` older than the minimum, and applies the migrations, pgvector among them
    /// (ADR-0128).
    pub async fn start(config: &Config, embedder: Arc<dyn Embedder>) -> Result<Self, Box<dyn std::error::Error>> {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .after_connect(|conn, _| {
                Box::pin(async move {
                    sqlx::Executor::execute(&mut *conn, crate::index::SESSION_SETTINGS).await?;
                    Ok(())
                })
            })
            .connect(&config.database_url)
            .await?;
        // #1128: before the migrations, which would create the extension at whatever version the image offers.
        crate::index::check_vector_version(&pool).await?;
        // sqlx applies each file in its own transaction, under an advisory lock: two replicas starting at once is safe.
        sqlx::migrate!("./migrations").run(&pool).await?;
        let index = ChunkIndex::new(embedder.model(), embedder.dimensions());
        let search_duration = opentelemetry::global::meter("agora-core")
            .f64_histogram("core.search.duration")
            .with_unit("ms")
            .with_description("Duration of a search, from the request to the chunks")
            .build();
        let extraction_failures = opentelemetry::global::meter("agora-core")
            .u64_counter("core.extract.failures")
            .with_description("Files whose text could not be extracted, by reason")
            .build();
        let revision_repairs = opentelemetry::global::meter("agora-core")
            .u64_counter("core.revision.repairs")
            .with_description("Writes that indexed again a published revision whose chunks were missing (ADR-0128)")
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
            revision_repairs,
            extractions: Arc::new(Semaphore::new(EXTRACTIONS_AT_ONCE)),
        })
    }

    /// The ids go to the log line, never to the metric's attributes; neither carries a text or a query. `kind` is
    /// `missing_chunks`: the published revision had fewer chunks of this model than the row counts, as every document
    /// has after the move from the former index until its next write (ADR-0128), and this write indexed it again.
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

    pub async fn health(&self) -> Result<(), CoreError> {
        sqlx::query("SELECT 1").execute(&self.pool).await?;
        Ok(())
    }
}
