//! Alone in its test binary, as tests/oauth_telemetry.rs: it installs the process's subscriber and meter provider. A
//! subscription's device code (#1165) keeps the provider's device id, the authorization code, the PKCE verifier and the
//! tokens out of logs, spans and metrics, and its renewals are counted by provider and outcome.
#![cfg(test)]

mod common;

use std::io::Write;
use std::sync::{Arc, Mutex};

use agora_credentials::config::Providers;
use agora_credentials::telemetry::{Export, subscriber};
use common::fake_codex::{Account, FakeCodex};
use common::{API, RUN_WORKER, TestVault, connection, workspace};
use opentelemetry_sdk::logs::InMemoryLogExporter;
use opentelemetry_sdk::metrics::data::{AggregatedMetrics, MetricData};
use opentelemetry_sdk::metrics::{InMemoryMetricExporter, PeriodicReader, SdkMeterProvider};
use opentelemetry_sdk::trace::InMemorySpanExporter;
use serde_json::json;

const CANARY: &str = "zqcodexcanaryxv";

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

// fails if: a log line, an exported log record, a span or a metric carries a secret of the device code or a token of
// the subscription; or its renewals are not counted under `openai_codex`
#[tokio::test]
async fn a_subscription_keeps_its_secrets_out_of_the_telemetry_and_counts_renewals() {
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

    let codex = FakeCodex::start().await;
    codex.set_token_prefix(CANARY);
    let vault = TestVault::start_with(Providers {
        openai_codex: Some(codex.client()),
        ..Providers::default()
    })
    .await;
    let ws = workspace();
    let (_, authorization) = vault
        .post_as(
            "/v1/subscriptions/device-authorization",
            &json!({ "workspace_id": ws, "connection_id": connection(), "provider": "openai_codex" }),
            Some(API),
        )
        .await;
    let poll = json!({ "workspace_id": ws, "authorization_id": authorization["authorization_id"] });
    let (pending, _) = vault
        .post_as("/v1/subscriptions/device-authorization/poll", &poll, Some(API))
        .await;
    codex.approve(
        authorization["user_code"].as_str().unwrap(),
        Account {
            id: "chatgpt-account-ada".to_string(),
            email: "ada@acme.test".to_string(),
        },
    );
    let (connected, body) = vault
        .post_as("/v1/subscriptions/device-authorization/poll", &poll, Some(API))
        .await;
    let credential = body["credential_id"].as_str().unwrap().to_string();
    let read = json!({ "workspace_id": ws, "credential_id": credential });
    let mut db = vault.admin().await;
    let near_its_end = "UPDATE credential SET access_token_expires_at = now() + interval '1 minute'";
    sqlx::query(near_its_end).execute(&mut db).await.unwrap();
    let (renewed, token) = vault
        .post_as("/v1/credentials/access-token", &read, Some(RUN_WORKER))
        .await;
    codex.revoke_all();
    sqlx::query(near_its_end).execute(&mut db).await.unwrap();
    let (invalid, _) = vault
        .post_as("/v1/credentials/access-token", &read, Some(RUN_WORKER))
        .await;

    assert_eq!((pending, connected, renewed, invalid), (200, 200, 200, 409));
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
            "outcome=invalid provider=openai_codex 1",
            "outcome=refreshed provider=openai_codex 1"
        ]
    );

    // The access token is a JWT: its claims, and so the canary, are base64 inside it.
    let access_token = token["access_token"].as_str().unwrap();
    let exported = format!("{:?}", spans.get_finished_spans().unwrap());
    let records = format!("{:?}", logs.get_emitted_logs().unwrap());
    let lines = String::from_utf8(stdout.0.lock().unwrap().clone()).unwrap();
    let measured = format!("{exported_metrics:?}");
    assert!(lines.contains("device authorization finished"), "{lines}");
    assert!(
        exported.contains("POST /v1/subscriptions/device-authorization/poll"),
        "{exported}"
    );
    for secret in [CANARY, access_token] {
        assert!(!exported.contains(secret), "a span carries a secret");
        assert!(!records.contains(secret), "an exported log record carries a secret");
        assert!(!lines.contains(secret), "a log line carries a secret");
        assert!(!measured.contains(secret), "a metric carries a secret");
    }
}
