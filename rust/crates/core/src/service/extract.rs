use std::time::Instant;

use axum::body::Bytes;
use opentelemetry::KeyValue;
use tokio::sync::oneshot;
use tracing::field;

use super::text::truncate;
use super::{Core, CoreError};
use crate::contract::{ExtractResponse, FileKind};
use crate::extract::{self, ExtractError, Extracted};

/// A reader runs on a thread of its own with a large stack: a PDF of deeply nested objects recurses deep, and a
/// stack overflow would take the whole Core down, where a panic is contained.
const READER_STACK_BYTES: usize = 64 * 1024 * 1024;

impl Core {
    /// The text of a file in sections (#249), cut at the limit per document as an upsert would cut it. The span says
    /// the type, the size, the rows, the duration and the outcome; never the file's text.
    pub async fn extract(&self, kind: FileKind, bytes: Bytes) -> Result<ExtractResponse, CoreError> {
        let span = tracing::info_span!(
            "core.extract",
            file.kind = kind_name(kind),
            file.size_bytes = bytes.len(),
            rows = field::Empty,
            text_bytes = field::Empty,
            truncated = field::Empty,
            duration_ms = field::Empty,
            outcome = field::Empty,
        );
        let started = Instant::now();
        let extracted = self.read(kind, bytes).await;
        span.record("duration_ms", started.elapsed().as_millis() as u64);
        let extracted = match extracted {
            Ok(extracted) => extracted,
            Err(error) => {
                span.record("outcome", error.reason());
                self.extraction_failures.add(
                    1,
                    &[
                        KeyValue::new("reason", error.reason()),
                        KeyValue::new("kind", kind_name(kind)),
                    ],
                );
                return Err(CoreError::Extract(error));
            }
        };
        let (sections, text_bytes, text_cut) = truncate(extracted.sections, self.max_text_bytes);
        let truncated = text_cut || extracted.rows_cut;
        if let Some(rows) = extracted.rows {
            span.record("rows", rows);
        }
        span.record("text_bytes", text_bytes);
        span.record("truncated", truncated);
        span.record("outcome", "extracted");
        Ok(ExtractResponse {
            sections,
            truncated,
            text_bytes,
            rows: extracted.rows,
        })
    }

    async fn read(&self, kind: FileKind, bytes: Bytes) -> Result<Extracted, ExtractError> {
        // The semaphore is never closed, so a failed acquire is a bug; it is answered as a file not read.
        let _permit = self.extractions.acquire().await.map_err(|_| ExtractError::Unreadable)?;
        let max_rows = self.max_table_rows;
        let max_text_bytes = self.max_text_bytes;
        let (sender, receiver) = oneshot::channel();
        std::thread::Builder::new()
            .name("core-extract".to_string())
            .stack_size(READER_STACK_BYTES)
            .spawn(move || {
                let _ = sender.send(extract::extract(kind, &bytes, max_rows, max_text_bytes));
            })
            .map_err(|_| ExtractError::Unreadable)?;
        receiver.await.unwrap_or(Err(ExtractError::Unreadable))
    }
}

fn kind_name(kind: FileKind) -> &'static str {
    match kind {
        FileKind::Pdf => "pdf",
        FileKind::Docx => "docx",
        FileKind::Pptx => "pptx",
        FileKind::Csv => "csv",
    }
}
