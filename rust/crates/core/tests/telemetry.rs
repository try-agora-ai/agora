//! Alone in its test binary: it installs the process's subscriber, which can only happen once per process.
#![cfg(test)]

mod common;

use std::io::Write;
use std::sync::{Arc, Mutex};

use agora_core::telemetry::{Export, subscriber};
use common::{TestCore, document, workspace};
use opentelemetry_sdk::logs::InMemoryLogExporter;
use opentelemetry_sdk::trace::InMemorySpanExporter;
use serde_json::json;

const CANARY: &str = "zqcanaryxv";

#[derive(Clone, Default)]
struct Buffer(Arc<Mutex<Vec<u8>>>);

impl Write for Buffer {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut buffer) = self.0.lock() {
            buffer.extend_from_slice(bytes);
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

// fails if: a log line, an exported log record or an exported span carries the text of a document, its title or
// the query (ADR-0014)
#[tokio::test]
async fn no_log_line_nor_exported_span_carries_document_text_title_or_query() {
    let spans = InMemorySpanExporter::default();
    let logs = InMemoryLogExporter::default();
    let stdout = Buffer::default();
    let writer = stdout.clone();
    let (installed, _telemetry) = subscriber(Export::Immediate(spans.clone(), logs.clone()), move || writer.clone());
    tracing::subscriber::set_global_default(installed).unwrap();

    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let mut doc = document(
        &ws,
        &ds,
        "page",
        &["page"],
        &[json!({ "level": 0, "prefix": CANARY, "content": CANARY })],
    );
    doc["title"] = json!(format!("{CANARY} title"));
    let (upserted, _) = core.post("/v1/documents", &doc).await;
    let found = core
        .search(&format!("{CANARY} query"), &ws, json!([{ "data_source_id": ds }]))
        .await;
    // A malformed body: serde quotes the bad value back to the caller, and it must stay out of the logs.
    let mut bad = doc.clone();
    bad["sections"] = json!(CANARY);
    let (refused, _) = core.post("/v1/documents", &bad).await;

    // #249: a file's text goes through the extraction, a broken file is refused, and neither leaves a trace.
    let (extracted, text) = core.extract("pdf", include_bytes!("fixtures/canary.pdf")).await;
    let (table, _) = core.extract("csv", format!("name\n{CANARY}\n").as_bytes()).await;
    let (broken, _) = core.extract("docx", format!("PK{CANARY}").as_bytes()).await;

    assert_eq!((upserted, found.len(), refused), (200, 1, 400));
    assert_eq!((extracted, table, broken), (200, 200, 422));
    assert!(
        text.to_string().contains(CANARY),
        "the canary is not in the extracted text"
    );
    let spans = spans.get_finished_spans().unwrap();
    let names: Vec<String> = spans.iter().map(|span| span.name.to_string()).collect();
    assert!(names.contains(&"core.upsert".to_string()), "{names:?}");
    assert!(names.contains(&"core.search".to_string()), "{names:?}");
    assert!(names.contains(&"POST /v1/search".to_string()), "{names:?}");
    let upsert = spans.iter().find(|span| span.name == "core.upsert").unwrap();
    let keys: Vec<String> = upsert.attributes.iter().map(|kv| kv.key.to_string()).collect();
    for key in [
        "chunk_count",
        "reused_chunks",
        "embedded_chunks",
        "truncated",
        "embedder_tokens",
    ] {
        assert!(keys.contains(&key.to_string()), "{keys:?}");
    }

    let extract = spans.iter().find(|span| span.name == "core.extract").unwrap();
    let keys: Vec<String> = extract.attributes.iter().map(|kv| kv.key.to_string()).collect();
    for key in [
        "file.kind",
        "file.size_bytes",
        "text_bytes",
        "truncated",
        "duration_ms",
        "outcome",
    ] {
        assert!(keys.contains(&key.to_string()), "{keys:?}");
    }
    assert!(
        spans
            .iter()
            .any(|span| span.name == "core.extract" && format!("{:?}", span.attributes).contains("file_unreadable")),
        "no span says the broken file was unreadable"
    );

    let exported = format!("{spans:?}");
    let records = format!("{:?}", logs.get_emitted_logs().unwrap());
    let lines = String::from_utf8(stdout.0.lock().unwrap().clone()).unwrap();
    assert!(lines.contains("request completed"), "{lines}");
    assert!(!exported.contains(CANARY), "a span carries the canary");
    assert!(!records.contains(CANARY), "an exported log record carries the canary");
    assert!(!lines.contains(CANARY), "a log line carries the canary");
}
