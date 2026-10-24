//! Alone in its test binary: it installs the process's subscriber and meter provider, which can only happen once per
//! process.
#![cfg(test)]

mod common;

use std::io::Write;
use std::sync::{Arc, Mutex};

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

fn removal(ws: &str, ds: &str, id: &str) -> Value {
    json!({ "workspace_id": ws, "data_source_id": ds, "document_id": id, "version": 2 })
}

/// The pending count and the age of the oldest, as the last export holds them.
fn gauges(exporter: &InMemoryMetricExporter) -> (u64, f64) {
    let finished = exporter.get_finished_metrics().unwrap();
    let Some(last) = finished.last() else {
        return (u64::MAX, f64::NAN);
    };
    let (mut pending, mut age) = (u64::MAX, f64::NAN);
    for metric in last.scope_metrics().flat_map(|scope| scope.metrics()) {
        match (metric.name(), metric.data()) {
            ("core.index_cleanup.pending", AggregatedMetrics::U64(MetricData::Gauge(gauge))) => {
                pending = gauge.data_points().map(|point| point.value()).sum();
            }
            ("core.index_cleanup.oldest_age", AggregatedMetrics::F64(MetricData::Gauge(gauge))) => {
                age = gauge.data_points().map(|point| point.value()).sum();
            }
            _ => {}
        }
    }
    (pending, age)
}

// fails if: the pending cleanups are not counted, the age of the oldest is not measured, or a finished cleanup is not
// logged by its ids, or a log line carries the document's text (ADR-0014)
#[tokio::test]
async fn pending_cleanups_are_counted_and_aged_and_each_finished_one_is_logged_by_its_ids() {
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
    core.post("/v1/documents", &note(&ws, &ds, "first")).await;
    core.post("/v1/documents", &note(&ws, &ds, "second")).await;
    qdrant.refuse();
    let (first_failed, _) = core.post("/v1/documents/remove", &removal(&ws, &ds, "first")).await;
    meter.force_flush().unwrap();
    let after_one = gauges(&exporter);
    core.execute_as_admin("UPDATE pending_index_cleanup SET created_at = now() - interval '1 hour'")
        .await;
    let (second_failed, _) = core.post("/v1/documents/remove", &removal(&ws, &ds, "second")).await;
    meter.force_flush().unwrap();
    let after_two = gauges(&exporter);
    qdrant.accept();
    let (first, _) = core.post("/v1/documents/remove", &removal(&ws, &ds, "first")).await;
    let (second, _) = core.post("/v1/documents/remove", &removal(&ws, &ds, "second")).await;
    meter.force_flush().unwrap();
    let after_recovery = gauges(&exporter);

    assert_eq!((first_failed, second_failed, first, second), (500, 500, 200, 200));
    assert_eq!(after_one.0, 1);
    assert!(
        after_one.1 < 60.0,
        "the first cleanup has just started waiting: {}",
        after_one.1
    );
    assert_eq!(after_two.0, 2);
    assert!(
        (3600.0..3660.0).contains(&after_two.1),
        "the oldest waited an hour: {}",
        after_two.1
    );
    assert_eq!(after_recovery, (0, 0.0));

    let lines = String::from_utf8(stdout.0.lock().unwrap().clone()).unwrap();
    assert!(!lines.contains(CANARY), "a log line carries the canary");
    let finished: Vec<(Value, Value, bool, bool)> = lines
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .map(|line| line["fields"].clone())
        .filter(|fields| fields["message"] == json!("index cleanup finished"))
        .map(|f| {
            (
                f["workspace_id"].clone(),
                f["data_source_id"].clone(),
                f["document_key"].as_str().is_some_and(|key| key.len() == 36),
                f["waited_ms"].as_i64().is_some_and(|ms| ms >= 3_600_000),
            )
        })
        .collect();
    assert_eq!(
        finished,
        vec![(json!(ws), json!(ds), true, true), (json!(ws), json!(ds), true, false)]
    );
}
