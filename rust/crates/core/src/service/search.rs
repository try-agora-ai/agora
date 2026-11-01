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

/// #506 (ADR-0042): the rounds a search may take to find `top_k` valid chunks, and the candidates it may ask of the index
/// in all; each round asks `DEPTH_GROWTH` times deeper than the one before.
const MAX_ROUNDS: u32 = 3;
const MAX_CANDIDATES: u64 = 400;
const DEPTH_GROWTH: u64 = 4;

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
            candidates = field::Empty,
            rounds = field::Empty,
            discarded = field::Empty,
            budget_exhausted = field::Empty,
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
        // #506: the candidates asked of the index are apart from the chunks returned. The check in Postgres drops the
        // chunks of a removed document or data source and of a revision the row has not published; while it leaves
        // fewer than `top_k`, the next round asks the index for the next candidates, with the same filter and the same
        // check, within the budget (ADR-0042).
        let top_k = u64::from(query.top_k);
        // At most 100, checked above.
        let wanted = query.top_k as usize;
        let mut chunks: Vec<ChunkHit> = Vec::with_capacity(wanted);
        let mut hidden: HashMap<Uuid, (RevisionOf, u64)> = HashMap::new();
        let mut asked: u64 = 0;
        let mut rounds: u32 = 0;
        let mut discarded: u64 = 0;
        let mut budget_exhausted = false;
        while chunks.len() < wanted {
            if rounds == MAX_ROUNDS || asked >= MAX_CANDIDATES {
                budget_exhausted = true;
                break;
            }
            // The depth of each round: `top_k`, then 4 times it, then 16 times, at most `MAX_CANDIDATES`.
            let depth = (top_k * DEPTH_GROWTH.pow(rounds)).min(MAX_CANDIDATES);
            let limit = depth - asked;
            let hits = self.index.search(filter, vector.clone(), asked, limit).await?;
            rounds += 1;
            asked = depth;
            let found = hits.len() as u64;
            let keys: Vec<Uuid> = hits.iter().map(|hit| hit.document_key).collect();
            let documents = store::active_documents(&self.pool, filter.workspace(), &keys).await?;
            for hit in hits {
                let Some(document) = documents.get(&hit.document_key) else {
                    discarded += 1;
                    continue;
                };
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
                    discarded += 1;
                    continue;
                }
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
            // The index has no more candidates inside the filter: a further round would find none.
            if found < limit {
                break;
            }
        }
        // Rounds go down the scores, so the first `top_k` valid chunks are the nearest.
        chunks.truncate(wanted);
        let span = tracing::Span::current();
        // As signed integers: the exporter writes an unsigned one as text. Each is at most `MAX_CANDIDATES`.
        span.record("candidates", asked as i64);
        span.record("rounds", i64::from(rounds));
        span.record("discarded", discarded as i64);
        span.record("budget_exhausted", budget_exhausted);
        for (of, chunks) in hidden.values() {
            self.revision_divergence(of, "search", *chunks);
        }
        Ok(chunks)
    }
}
