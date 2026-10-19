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

use opentelemetry::metrics::{Counter, Histogram};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use tokio::sync::Semaphore;

use crate::config::Config;
use crate::embedder::{EmbedError, Embedder};
use crate::extract::ExtractError;
use crate::index::{ChunkIndex, IndexError};
use crate::split::{SplitError, Tokenizer};
use crate::store::StoreError;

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
        )?;
        index.ensure_collection().await?;
        let search_duration = opentelemetry::global::meter("agora-core")
            .f64_histogram("core.search.duration")
            .with_unit("ms")
            .with_description("Duration of a search, from the request to the chunks")
            .build();
        let extraction_failures = opentelemetry::global::meter("agora-core")
            .u64_counter("core.extract.failures")
            .with_description("Files whose text could not be extracted, by reason")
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
            extractions: Arc::new(Semaphore::new(EXTRACTIONS_AT_ONCE)),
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
}
