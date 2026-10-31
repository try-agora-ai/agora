//! Alone in its test binary, as tests/oauth_telemetry.rs: it installs the process's subscriber. The authorization at a
//! remote MCP server (#621) keeps the client secrets, the state and the PKCE verifier out of logs, spans, metrics and
//! the vault's answers.
#![cfg(test)]

mod common;

use std::io::Write;
use std::sync::{Arc, Mutex};

use agora_credentials::telemetry::{Export, subscriber};
use common::fake_authorization_server::{FakeAuthorizationServer, Options};
use common::{API, TestVault, connection, workspace};
use opentelemetry_sdk::logs::InMemoryLogExporter;
use opentelemetry_sdk::metrics::{InMemoryMetricExporter, PeriodicReader, SdkMeterProvider};
use opentelemetry_sdk::trace::InMemorySpanExporter;
use serde_json::json;

const CANARY: &str = "zqmcpcanaryxv";
const REDIRECT: &str = "http://web.test/api/library/tools/callback";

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

// fails if: a log line, an exported log record, a span, a metric or an answer of the vault carries a client secret, or
// a log or span carries the state, of an authorization that went through or of one refused
#[tokio::test]
async fn the_authorization_keeps_its_secrets_out_of_the_telemetry_and_the_answers() {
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

    let server = FakeAuthorizationServer::start(Options {
        secret_prefix: format!("{CANARY}-"),
        ..Options::default()
    })
    .await;
    let refusing = FakeAuthorizationServer::start(Options {
        without_s256: true,
        ..Options::default()
    })
    .await;
    let vault = TestVault::start_for_mcp(vec![server.host(), refusing.host()]).await;
    let ws = workspace();
    let request = |server_url: String, state: &str| {
        json!({
            "workspace_id": ws, "connection_id": connection(), "server_url": server_url,
            "state": format!("{CANARY}-{state}"), "redirect_uri": REDIRECT,
        })
    };
    let mut catalog = request(server.server_url(), "catalog");
    catalog["client"] = json!({
        "client_id": "catalog-client", "client_secret": format!("{CANARY}-catalog-secret"),
        "token_endpoint_auth_method": "client_secret_basic",
    });

    let mut answers = Vec::new();
    for body in [
        request(server.server_url(), "dynamic"),
        catalog,
        request(refusing.server_url(), "refused"),
        request("https://169.254.169.254/latest".to_string(), "metadata"),
    ] {
        answers.push(vault.post_as("/v1/mcp/authorization-url", &body, Some(API)).await);
    }

    let statuses: Vec<u16> = answers.iter().map(|(status, _)| *status).collect();
    assert_eq!(statuses, vec![200, 200, 502, 422]);
    assert_eq!(server.registrations().len(), 1);
    let answered = format!("{answers:?}");
    assert!(
        !answered.contains("secret"),
        "an answer carries a client secret: {answered}"
    );
    meter.force_flush().unwrap();
    let exported = format!("{:?}", spans.get_finished_spans().unwrap());
    let records = format!("{:?}", logs.get_emitted_logs().unwrap());
    let lines = String::from_utf8(stdout.0.lock().unwrap().clone()).unwrap();
    let measured = format!("{:?}", metrics.get_finished_metrics().unwrap());
    assert!(exported.contains("POST /v1/mcp/authorization-url"), "{exported}");
    assert!(lines.contains("provider unavailable"), "{lines}");
    assert!(!exported.contains(CANARY), "a span carries the canary");
    assert!(!records.contains(CANARY), "an exported log record carries the canary");
    assert!(!lines.contains(CANARY), "a log line carries the canary");
    assert!(!measured.contains(CANARY), "a metric carries the canary");
}
