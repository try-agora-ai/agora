//! Alone in its test binary, as tests/oauth_telemetry.rs: it installs the process's subscriber. The authorization at a
//! remote MCP server (#621) and its tokens (#628) keep the client secrets, the state, the PKCE verifier, the codes and
//! the tokens out of logs, spans, metrics and the vault's answers, and the renewals are counted by provider and outcome.
#![cfg(test)]

mod common;

use std::io::Write;
use std::sync::{Arc, Mutex};

use agora_credentials::telemetry::{Export, subscriber};
use common::fake_authorization_server::{FakeAuthorizationServer, Options};
use common::{API, RUN_WORKER, TestVault, connection, workspace};
use opentelemetry_sdk::logs::InMemoryLogExporter;
use opentelemetry_sdk::metrics::data::{AggregatedMetrics, MetricData};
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
        token_prefix: format!("{CANARY}-"),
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
        "token_endpoint_auth_method": "client_secret_basic", "issuer": server.url,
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

    // #628: the exchange, a refused code, a renewal and a refresh token the server no longer takes.
    let conn = connection();
    let mut started = request(server.server_url(), "flow");
    started["connection_id"] = json!(conn);
    let (_, address) = vault.post_as("/v1/mcp/authorization-url", &started, Some(API)).await;
    let code = server.approve(address["authorization_url"].as_str().unwrap());
    let exchange = |code: String| {
        json!({
            "workspace_id": ws, "connection_id": conn, "state": format!("{CANARY}-flow"),
            "code": code, "redirect_uri": REDIRECT,
        })
    };
    answers.push(vault.post_as("/v1/mcp/connect", &exchange(code), Some(API)).await);
    let credential = answers[4].1["credential_id"].as_str().unwrap().to_string();
    let (_, address) = vault.post_as("/v1/mcp/authorization-url", &started, Some(API)).await;
    server.approve(address["authorization_url"].as_str().unwrap());
    answers.push(
        vault
            .post_as("/v1/mcp/connect", &exchange(format!("{CANARY}-wrong-code")), Some(API))
            .await,
    );
    // #673: a member's own account on the same Connection, with the workspace's client and a new verifier.
    let person = format!("user_{}", uuid::Uuid::now_v7());
    let personal_start = json!({
        "workspace_id": ws, "connection_id": conn, "user_id": person,
        "state": format!("{CANARY}-personal"), "redirect_uri": REDIRECT,
    });
    let (started_personal, address) = vault
        .post_as("/v1/mcp/personal-authorization-url", &personal_start, Some(API))
        .await;
    let mut personal_exchange = exchange(server.approve(address["authorization_url"].as_str().unwrap()));
    personal_exchange["state"] = json!(format!("{CANARY}-personal"));
    personal_exchange["user_id"] = json!(person);
    let (connected_personal, personal) = vault.post_as("/v1/mcp/connect", &personal_exchange, Some(API)).await;
    let personal_read = json!({ "workspace_id": ws, "credential_id": personal["credential_id"], "user_id": person });
    let (read_personal, personal_token) = vault
        .post_as("/v1/credentials/access-token", &personal_read, Some(RUN_WORKER))
        .await;
    assert_eq!((started_personal, connected_personal, read_personal), (200, 201, 200));
    assert!(personal_token["access_token"].as_str().unwrap().starts_with(CANARY));
    let mut db = vault.admin().await;
    let expire = "UPDATE credential SET access_token_expires_at = now() - interval '1 minute'";
    let read = json!({ "workspace_id": ws, "credential_id": credential });
    sqlx::query(expire).execute(&mut db).await.unwrap();
    let (renewed, _) = vault
        .post_as("/v1/credentials/access-token", &read, Some(RUN_WORKER))
        .await;
    server.revoke();
    sqlx::query(expire).execute(&mut db).await.unwrap();
    let (invalid, _) = vault
        .post_as("/v1/credentials/access-token", &read, Some(RUN_WORKER))
        .await;
    assert_eq!((renewed, invalid), (200, 409));

    let statuses: Vec<u16> = answers.iter().map(|(status, _)| *status).collect();
    assert_eq!(statuses, vec![200, 200, 502, 422, 201, 422]);
    // The flow's request has no catalog client, so it never reuses the catalog's and registers one of its own (#628).
    assert_eq!(server.registrations().len(), 2);
    let answered = format!("{answers:?}");
    assert!(
        !answered.contains("secret") && !answered.contains(&format!("{CANARY}-access")),
        "an answer carries a client secret or a token: {answered}"
    );
    meter.force_flush().unwrap();
    let exported = format!("{:?}", spans.get_finished_spans().unwrap());
    let records = format!("{:?}", logs.get_emitted_logs().unwrap());
    let lines = String::from_utf8(stdout.0.lock().unwrap().clone()).unwrap();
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
        vec!["outcome=invalid provider=mcp 1", "outcome=refreshed provider=mcp 1"]
    );
    let measured = format!("{exported_metrics:?}");
    assert!(exported.contains("POST /v1/mcp/authorization-url"), "{exported}");
    assert!(lines.contains("provider unavailable"), "{lines}");
    assert!(!exported.contains(CANARY), "a span carries the canary");
    assert!(!records.contains(CANARY), "an exported log record carries the canary");
    assert!(!lines.contains(CANARY), "a log line carries the canary");
    assert!(!measured.contains(CANARY), "a metric carries the canary");
}
