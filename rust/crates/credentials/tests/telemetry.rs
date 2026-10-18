//! Alone in its test binary: it installs the process's subscriber and meter provider, which can only happen once per
//! process.
#![cfg(test)]

mod common;

use std::io::Write;
use std::sync::{Arc, Mutex};

use agora_credentials::telemetry::{Export, subscriber};
use common::{API, CONNECTORS, KEY, TestVault, connection, store_body, workspace};
use opentelemetry_sdk::logs::InMemoryLogExporter;
use opentelemetry_sdk::metrics::data::{AggregatedMetrics, MetricData};
use opentelemetry_sdk::metrics::{InMemoryMetricExporter, PeriodicReader, SdkMeterProvider};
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

/// The key as the environment writes it, to look for it in the output.
fn key_in_hex() -> String {
    KEY.iter().map(|byte| format!("{byte:02x}")).collect()
}

// fails if: a log line, an exported log record, an exported span or a metric carries a token, the key or an
// account's names; or the operations are not counted by operation and outcome
#[tokio::test]
async fn no_log_span_or_metric_carries_a_token_the_key_or_an_account() {
    let spans = InMemorySpanExporter::default();
    let logs = InMemoryLogExporter::default();
    let metrics = InMemoryMetricExporter::default();
    let meter = SdkMeterProvider::builder()
        .with_reader(PeriodicReader::builder(metrics.clone()).build())
        .build();
    opentelemetry::global::set_meter_provider(meter.clone());
    let stdout = Buffer::default();
    let writer = stdout.clone();
    let (installed, _telemetry) = subscriber(Export::Immediate(spans.clone(), logs.clone()), move || writer.clone());
    tracing::subscriber::set_global_default(installed).unwrap();

    let vault = TestVault::start().await;
    let (ws, conn) = (workspace(), connection());
    let mut body = store_body(&ws, &conn, &format!("{CANARY}-access"), &format!("{CANARY}-refresh"));
    body["account"] = json!({ "id": format!("{CANARY}-id"), "name": format!("{CANARY}-name"), "email": null });
    let (stored, created) = vault.post_as("/v1/credentials", &body, Some(API)).await;
    let id = created["credential_id"].as_str().unwrap().to_string();
    let one = json!({ "workspace_id": ws, "credential_id": id });
    let (read, _) = vault
        .post_as("/v1/credentials/access-token", &one, Some(CONNECTORS))
        .await;
    let (refused, _) = vault.post_as("/v1/credentials/access-token", &one, Some(API)).await;
    // A malformed body: serde quotes the bad value back to the caller, and it must stay out of the logs.
    let mut bad = body.clone();
    bad["tokens"] = json!(format!("{CANARY}-malformed"));
    let (malformed, _) = vault.post_as("/v1/credentials", &bad, Some(API)).await;
    // A value that does not open: the failure is logged, and the log names the credential, not the value.
    let mut db = vault.admin().await;
    sqlx::query("UPDATE credential SET encrypted_access_token = decode('00112233445566778899aabbccddeeff00', 'hex')")
        .execute(&mut db)
        .await
        .unwrap();
    let (broken, _) = vault
        .post_as("/v1/credentials/access-token", &one, Some(CONNECTORS))
        .await;

    assert_eq!((stored, read, refused, malformed, broken), (201, 200, 403, 400, 500));
    meter.force_flush().unwrap();
    let exported_metrics = metrics.get_finished_metrics().unwrap();
    let mut counted = Vec::new();
    for metric in exported_metrics
        .iter()
        .flat_map(|resource| resource.scope_metrics())
        .flat_map(|scope| scope.metrics())
        .filter(|metric| metric.name() == "credentials.operations")
    {
        if let AggregatedMetrics::U64(MetricData::Sum(sum)) = metric.data() {
            for point in sum.data_points() {
                let mut labels: Vec<String> = point
                    .attributes()
                    .map(|kv| format!("{}={}", kv.key, kv.value))
                    .collect();
                labels.sort();
                counted.push(format!("{} {}", labels.join(" "), point.value()));
            }
        }
    }
    counted.sort();
    assert_eq!(
        counted,
        vec![
            "operation=read_access_token outcome=forbidden 1",
            "operation=read_access_token outcome=internal 1",
            "operation=read_access_token outcome=ok 1",
            "operation=store outcome=invalid_request 1",
            "operation=store outcome=ok 1",
        ]
    );

    let exported = format!("{:?}", spans.get_finished_spans().unwrap());
    let records = format!("{:?}", logs.get_emitted_logs().unwrap());
    let lines = String::from_utf8(stdout.0.lock().unwrap().clone()).unwrap();
    let measured = format!("{exported_metrics:?}");
    assert!(lines.contains("request completed"), "{lines}");
    assert!(lines.contains("a sealed value could not be opened"), "{lines}");
    assert!(exported.contains("POST /v1/credentials/access-token"), "{exported}");
    for secret in [CANARY.to_string(), key_in_hex()] {
        assert!(!exported.contains(&secret), "a span carries {secret}");
        assert!(!records.contains(&secret), "an exported log record carries {secret}");
        assert!(!lines.contains(&secret), "a log line carries {secret}");
        assert!(!measured.contains(&secret), "a metric carries {secret}");
    }
}
