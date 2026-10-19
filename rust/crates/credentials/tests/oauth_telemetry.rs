//! Alone in its test binary, as tests/telemetry.rs: it installs the process's subscriber and meter provider. The OAuth
//! flow (#247) keeps the client secret, the state, the code and the tokens out of logs, spans and metrics, and counts
//! the renewals by provider and outcome.
#![cfg(test)]

mod common;

use std::io::Write;
use std::sync::{Arc, Mutex};

use agora_credentials::telemetry::{Export, subscriber};
use common::fake_provider::{Account, FakeProvider};
use common::{API, TestVault, connection, workspace};
use opentelemetry_sdk::logs::InMemoryLogExporter;
use opentelemetry_sdk::metrics::data::{AggregatedMetrics, MetricData};
use opentelemetry_sdk::metrics::{InMemoryMetricExporter, PeriodicReader, SdkMeterProvider};
use opentelemetry_sdk::trace::InMemorySpanExporter;
use serde_json::json;

const CANARY: &str = "zqoauthcanaryxv";
const REDIRECT: &str = "http://web.test/api/library/connections/callback";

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

// fails if: a log line, an exported log record, a span or a metric carries the client secret, the state, a code or a
// token of the OAuth flow; or the renewals are not counted by provider and outcome
#[tokio::test]
async fn the_oauth_flow_keeps_its_secrets_out_of_the_telemetry_and_counts_renewals() {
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

    let provider = FakeProvider::start(&format!("{CANARY}-client-secret")).await;
    provider.set_token_prefix(CANARY);
    let vault = TestVault::start_with(provider.providers()).await;
    let account = Account {
        id: "notion-ws-1".to_string(),
        name: "Acme wiki".to_string(),
        email: "agora-admin@acme.test".to_string(),
    };
    let ws = workspace();
    let connect = |code: String| {
        json!({
            "workspace_id": ws, "connection_id": connection(), "provider": "notion",
            "code": code, "redirect_uri": REDIRECT,
        })
    };

    let address = json!({ "provider": "google_drive", "state": format!("{CANARY}-state"), "redirect_uri": REDIRECT });
    let (addressed, _) = vault.post_as("/v1/oauth/authorization-url", &address, Some(API)).await;
    let (connected, body) = vault
        .post_as(
            "/v1/oauth/connect",
            &connect(provider.code_for(account.clone())),
            Some(API),
        )
        .await;
    let (refused, _) = vault
        .post_as("/v1/oauth/connect", &connect(format!("{CANARY}-code")), Some(API))
        .await;
    provider.fail_next_with(500);
    let (down, _) = vault
        .post_as(
            "/v1/oauth/connect",
            &connect(provider.code_for(account.clone())),
            Some(API),
        )
        .await;
    let credential = body["credential_id"].as_str().unwrap().to_string();
    let mut db = vault.admin().await;
    let expire = "UPDATE credential SET access_token_expires_at = now() - interval '1 minute'";
    sqlx::query(expire).execute(&mut db).await.unwrap();
    let (renewed, _) = vault.read_token(&ws, &credential).await;
    provider.revoke("notion-ws-1");
    sqlx::query(expire).execute(&mut db).await.unwrap();
    let (invalid, _) = vault.read_token(&ws, &credential).await;

    assert_eq!(
        (addressed, connected, refused, down, renewed, invalid),
        (200, 201, 422, 502, 200, 409)
    );
    meter.force_flush().unwrap();
    let exported_metrics = metrics.get_finished_metrics().unwrap();
    let mut counted = Vec::new();
    for metric in exported_metrics
        .iter()
        .flat_map(|resource| resource.scope_metrics())
        .flat_map(|scope| scope.metrics())
        .filter(|metric| metric.name() == "credentials.refreshes")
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
            "outcome=invalid provider=notion 1",
            "outcome=refreshed provider=notion 1"
        ]
    );

    let exported = format!("{:?}", spans.get_finished_spans().unwrap());
    let records = format!("{:?}", logs.get_emitted_logs().unwrap());
    let lines = String::from_utf8(stdout.0.lock().unwrap().clone()).unwrap();
    let measured = format!("{exported_metrics:?}");
    assert!(lines.contains("access token renewal"), "{lines}");
    assert!(exported.contains("POST /v1/oauth/connect"), "{exported}");
    assert!(!exported.contains(CANARY), "a span carries the canary");
    assert!(!records.contains(CANARY), "an exported log record carries the canary");
    assert!(!lines.contains(CANARY), "a log line carries the canary");
    assert!(!measured.contains(CANARY), "a metric carries the canary");
}
