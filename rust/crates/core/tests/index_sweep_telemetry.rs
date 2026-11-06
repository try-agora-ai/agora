//! Alone in its test binary: it installs the process's subscriber and meter provider, which can only happen once per
//! process.
#![cfg(test)]

mod common;

use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use agora_core::telemetry::{Export, NoLogs, NoSpans, subscriber};
use common::held_delete::HeldDelete;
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

fn note(ws: &str, ds: &str, id: &str) -> Value {
    let text = format!("{CANARY} note {id}.");
    let mut body = document(ws, ds, id, &[id], &[json!({ "level": 0, "content": text })]);
    body["version"] = json!(1);
    body
}

/// The writes recorded and the count of each kind the sweep took out, as the last export holds them.
fn measured(exporter: &InMemoryMetricExporter) -> (u64, Vec<(String, u64)>) {
    let finished = exporter.get_finished_metrics().unwrap();
    let Some(last) = finished.last() else {
        return (u64::MAX, Vec::new());
    };
    let (mut recorded, mut cleaned) = (u64::MAX, Vec::new());
    for metric in last.scope_metrics().flat_map(|scope| scope.metrics()) {
        match (metric.name(), metric.data()) {
            ("core.index_write.pending", AggregatedMetrics::U64(MetricData::Gauge(gauge))) => {
                recorded = gauge.data_points().map(|point| point.value()).sum();
            }
            ("core.index_sweep.cleaned", AggregatedMetrics::U64(MetricData::Sum(sum))) => {
                for point in sum.data_points() {
                    let attributes: Vec<String> = point
                        .attributes()
                        .map(|kv| format!("{}={}", kv.key, kv.value))
                        .collect();
                    cleaned.push((attributes.join(","), point.value()));
                }
            }
            _ => {}
        }
    }
    cleaned.sort();
    (recorded, cleaned)
}

// fails if: the sweep does not count what it took out by kind, does not measure the writes still recorded, or does
// not log each swept document by its ids, or a log line or an attribute carries the document's text (ADR-0014)
#[tokio::test]
async fn the_sweep_counts_what_it_took_out_and_logs_each_document_by_its_ids() {
    let stdout = Buffer::default();
    let writer = stdout.clone();
    let (installed, _telemetry) = subscriber::<NoSpans, NoLogs, _>(Export::None, move || writer.clone());
    tracing::subscriber::set_global_default(installed).unwrap();
    let exporter = InMemoryMetricExporter::default();
    let meter = SdkMeterProvider::builder()
        .with_periodic_exporter(exporter.clone())
        .build();
    opentelemetry::global::set_meter_provider(meter.clone());
    let qdrant = HeldDelete::start(&common::qdrant_url()).await;
    let core = TestCore::start_through(&qdrant.url).await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.post("/v1/documents", &note(&ws, &ds, "removed")).await;
    // A first write that fails after Qdrant, and a removal whose deletion Qdrant refuses: neither is repeated.
    core.execute_as_admin(
        "CREATE FUNCTION refuse_new_document() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN RAISE EXCEPTION 'the test refuses the new document'; END $$;
         CREATE TRIGGER refuse_new_document BEFORE INSERT ON document FOR EACH ROW
           EXECUTE FUNCTION refuse_new_document();",
    )
    .await;
    let (failed, _) = core.post("/v1/documents", &note(&ws, &ds, "abandoned")).await;
    core.execute_as_admin("DROP TRIGGER refuse_new_document ON document; DROP FUNCTION refuse_new_document();")
        .await;
    qdrant.refuse();
    let removal = json!({ "workspace_id": ws, "data_source_id": ds, "document_id": "removed", "version": 2 });
    let (removal_failed, _) = core.post("/v1/documents/remove", &removal).await;
    qdrant.accept();

    let sweep = core.sweep(Duration::ZERO).await;
    meter.force_flush().unwrap();

    assert_eq!((failed, removal_failed), (500, 500));
    assert_eq!((sweep.writes, sweep.cleanups), (1, 1));
    assert_eq!(
        measured(&exporter),
        (
            0,
            vec![
                ("kind=abandoned_write".to_string(), 1),
                ("kind=pending_cleanup".to_string(), 1)
            ]
        )
    );
    let lines = String::from_utf8(stdout.0.lock().unwrap().clone()).unwrap();
    assert!(!lines.contains(CANARY), "a log line carries the canary");
    let swept: Vec<(Value, Value, Value, bool)> = lines
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .map(|line| line["fields"].clone())
        .filter(|fields| {
            fields["message"] == json!("index swept a document") || fields["message"] == json!("index cleanup finished")
        })
        .map(|f| {
            (
                f["message"].clone(),
                f["workspace_id"].clone(),
                f["data_source_id"].clone(),
                f["document_key"].as_str().is_some_and(|key| key.len() == 36),
            )
        })
        .collect();
    assert_eq!(
        swept,
        vec![
            (json!("index swept a document"), json!(ws), json!(ds), true),
            (json!("index cleanup finished"), json!(ws), json!(ds), true),
        ]
    );
}
