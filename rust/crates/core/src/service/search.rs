use std::time::Instant;

use opentelemetry::KeyValue;
use tracing::{Instrument, field};

use super::text::check_length;
use super::{Core, CoreError};
use crate::contract::{ChunkHit, SearchRequest};
use crate::embedder::EmbedError;
use crate::filter::SearchFilter;

impl Core {
    /// The search takes a `SearchFilter`, which only exists non-empty; the index has no search without one.
    pub async fn search(&self, query: &SearchRequest, filter: SearchFilter) -> Result<Vec<ChunkHit>, CoreError> {
        let started = Instant::now();
        let span = tracing::info_span!(
            "core.search",
            top_k = query.top_k,
            slices = filter.slice_count(),
            cut_by_time = filter.cut_by_time(),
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
        // ADR-0127: one statement finds the nearest `top_k` inside the filter, among the chunks of each document's
        // published revision, and reads their documents in the same snapshot: nothing is dropped afterwards, and there
        // is no second round (#506).
        let hits = self.index.search(&self.pool, filter, &vector, query.top_k).await?;
        let chunks: Vec<ChunkHit> = hits
            .into_iter()
            .map(|hit| ChunkHit {
                text: hit.text,
                score: hit.score,
                document_id: hit.document_id,
                data_source_id: hit.data_source,
                title: hit.title,
                source_url: hit.source_url,
                source_kind: hit.source_kind,
                chunk_offset: hit.chunk_offset,
                updated_at_ms: hit.updated_at_ms,
                path: hit.path,
                parents: hit.parents,
            })
            .collect();
        Ok(chunks)
    }
}
