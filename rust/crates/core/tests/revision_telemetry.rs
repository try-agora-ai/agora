//! Alone in its test binary: it installs the process's subscriber and meter provider, which can only happen once per
//! process.
#![cfg(test)]

mod common;

use std::io::Write;
use std::sync::{Arc, Mutex};

use agora_core::telemetry::{Export, NoLogs, NoSpans, subscriber};
use common::{TestCore, document, workspace};
use opentelemetry_sdk::metrics::data::{AggregatedMetrics, MetricData};
use opentelemetry_sdk::metrics::{InMemoryMetricExporter, SdkMeterProvider};
use serde_json::{Value, json};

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

fn page(ws: &str, ds: &str, text: &str, version: i64) -> Value {
    let mut body = document(ws, ds, "page", &["page"], &[json!({ "level": 0, "content": text })]);
    body["version"] = json!(version);
    body
}

/// The sum the counter `name` holds for the data points with the attribute `key` = `value`.
fn counted(exporter: &InMemoryMetricExporter, name: &str, key: &str, value: &str) -> u64 {
    let mut total = 0;
    let finished = exporter.get_finished_metrics().unwrap();
    // Cumulative: the last export holds the totals.
    let Some(last) = finished.last() else { return 0 };
    for metric in last.scope_metrics().flat_map(|scope| scope.metrics()) {
        if metric.name() != name {
            continue;
        }
        let AggregatedMetrics::U64(MetricData::Sum(sum)) = metric.data() else {
            continue;
        };
        for point in sum.data_points() {
            if point
                .attributes()
                .any(|kv| kv.key.as_str() == key && kv.value.as_str() == value)
            {
                total += point.value();
            }
        }
    }
    total
}

// fails if: a divergence between the index and the row, or its repair, is not counted, or its log line lacks the ids
// and the version, or carries the text of the document or the query (ADR-0014)
#[tokio::test]
async fn divergences_and_repairs_are_counted_and_logged_with_ids_and_versions_only() {
    let stdout = Buffer::default();
    let writer = stdout.clone();
    let (installed, _telemetry) = subscriber::<NoSpans, NoLogs, _>(Export::None, move || writer.clone());
    tracing::subscriber::set_global_default(installed).unwrap();
    let exporter = InMemoryMetricExporter::default();
    let meter = SdkMeterProvider::builder()
        .with_periodic_exporter(exporter.clone())
        .build();
    opentelemetry::global::set_meter_provider(meter.clone());

    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let published = format!("{CANARY} published text.");
    core.post("/v1/documents", &page(&ws, &ds, &published, 1)).await;
    core.forget_indexed_chunks(&ws).await;
    let (missing, _) = core.post("/v1/documents", &page(&ws, &ds, &published, 2)).await;
    core.execute_as_admin(
        "CREATE FUNCTION refuse_new_text() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN RAISE EXCEPTION 'the test refuses the new text'; END $$;
         CREATE TRIGGER refuse_new_text BEFORE UPDATE ON document FOR EACH ROW
           WHEN (NEW.text_hash <> OLD.text_hash) EXECUTE FUNCTION refuse_new_text();",
    )
    .await;
    let (failed, _) = core
        .post("/v1/documents", &page(&ws, &ds, &format!("{CANARY} refused text."), 3))
        .await;
    let found = core
        .search(&format!("{CANARY} query"), &ws, json!([{ "data_source_id": ds }]))
        .await;
    core.execute_as_admin("DROP TRIGGER refuse_new_text ON document; DROP FUNCTION refuse_new_text();")
        .await;
    let (stale, _) = core.post("/v1/documents", &page(&ws, &ds, &published, 4)).await;
    meter.force_flush().unwrap();

    assert_eq!((missing, failed, stale, found.len()), (200, 500, 200, 1));
    let repairs = "core.revision.repairs";
    let divergences = "core.revision.divergences";
    assert_eq!(counted(&exporter, repairs, "kind", "missing_chunks"), 1);
    assert_eq!(counted(&exporter, repairs, "kind", "stale_chunks"), 1);
    assert_eq!(counted(&exporter, divergences, "found_in", "upsert"), 2);
    assert_eq!(counted(&exporter, divergences, "found_in", "search"), 1);

    let lines = String::from_utf8(stdout.0.lock().unwrap().clone()).unwrap();
    assert!(!lines.contains(CANARY), "a log line carries the canary");
    // The kind or where it was found, then the version and the ids of every line with `message`.
    let seen = |message: &str, what: &str| -> Vec<(Value, Value, Value, Value, bool)> {
        lines
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .map(|line| line["fields"].clone())
            .filter(|fields| fields["message"] == json!(message))
            .map(|f| {
                (
                    f[what].clone(),
                    f["version"].clone(),
                    f["workspace_id"].clone(),
                    f["data_source_id"].clone(),
                    f["document_key"].as_str().is_some_and(|key| key.len() == 36),
                )
            })
            .collect()
    };
    assert_eq!(
        seen("revision repaired in the index", "kind"),
        vec![
            (json!("missing_chunks"), json!(2), json!(ws), json!(ds), true),
            (json!("stale_chunks"), json!(4), json!(ws), json!(ds), true),
        ]
    );
    // The search logs the version the document has published: version 3 failed.
    assert_eq!(
        seen("chunks of an unpublished revision", "found_in"),
        vec![
            (json!("upsert"), json!(2), json!(ws), json!(ds), true),
            (json!("search"), json!(2), json!(ws), json!(ds), true),
            (json!("upsert"), json!(4), json!(ws), json!(ds), true),
        ]
    );
}
