use std::collections::HashMap;
use std::time::Instant;

use opentelemetry::KeyValue;
use tracing::{Instrument, field};
use uuid::Uuid;

use super::text::check_length;
use super::{Core, CoreError, RevisionOf};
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
        let hits = self.index.search(filter, vector, u64::from(query.top_k)).await?;
        let keys: Vec<Uuid> = hits.iter().map(|hit| hit.document_key).collect();
        let documents = store::active_documents(&self.pool, filter.workspace(), &keys).await?;
        let mut hidden: HashMap<Uuid, (RevisionOf, u64)> = HashMap::new();
        let chunks = hits
            .into_iter()
            .filter_map(|hit| {
                let document = documents.get(&hit.document_key)?;
                // #323: the index is written before the row publishes the revision, and cleaned after; a chunk of
                // another revision is from a write that failed, or that the row has not published yet.
                if hit.revision != document.text_hash {
                    let of = || RevisionOf {
                        workspace: filter.workspace(),
                        data_source: hit.data_source,
                        document_key: hit.document_key,
                        version: document.version,
                    };
                    hidden.entry(hit.document_key).or_insert_with(|| (of(), 0)).1 += 1;
                    return None;
                }
                Some(ChunkHit {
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
                })
            })
            .collect();
        for (of, chunks) in hidden.values() {
            self.revision_divergence(of, "search", *chunks);
        }
        Ok(chunks)
    }
}
