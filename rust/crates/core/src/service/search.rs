use std::time::Instant;

use opentelemetry::KeyValue;
use tracing::{Instrument, field};

use super::text::check_length;
use super::{Core, CoreError};
use crate::contract::{ChunkHit, SearchRequest};
use crate::embedder::EmbedError;
use crate::filter::SearchFilter;
use crate::store;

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
        // ADR-0127: the index holds only the chunks of each document's published revision, and the query keeps only
        // active documents and data sources, so the nearest `top_k` inside the filter are the answer: no candidate is
        // dropped afterwards, and there is no second round (#506).
        let hits = self.index.search(&self.pool, filter, &vector, query.top_k).await?;
        let keys: Vec<_> = hits.iter().map(|hit| hit.document_key).collect();
        let documents = store::active_documents(&self.pool, filter.workspace(), &keys).await?;
        let mut chunks = Vec::with_capacity(hits.len());
        for hit in hits {
            // Removed between the two reads: left out, as it would be a moment later.
            let Some(document) = documents.get(&hit.document_key) else {
                continue;
            };
            chunks.push(ChunkHit {
                text: hit.text,
                score: hit.score,
                document_id: document.external_id.clone(),
                data_source_id: hit.data_source,
                title: document.title.clone(),
                source_url: document.source_url.clone(),
                source_kind: document.source_kind,
                chunk_offset: hit.chunk_offset,
                updated_at_ms: document.updated_at_ms,
                path: document.path.clone(),
                parents: document.parents.clone(),
            });
        }
        Ok(chunks)
    }
}
