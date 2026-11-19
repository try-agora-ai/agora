//! A vault for one test, against the real Postgres (ADR-0007): its own database, dropped when the test ends. The
//! address comes from TEST_DATABASE_ADMIN_URL, read from the environment or from the repository's .env.

// Test code: `unwrap` and `expect` are allowed here (rust/clippy.toml), and not every test uses every helper.
#![cfg(test)]
#![allow(dead_code)]

pub mod fake_authorization_server;
pub mod fake_codex;
pub mod fake_provider;

use std::sync::Arc;

use agora_credentials::config::{Caller, Config, Providers};
use agora_credentials::policy::Service;
use agora_credentials::service::Vault;
use serde_json::{Value, json};
use sqlx::Connection;
use uuid::Uuid;

pub const API: &str = "test-token-of-the-api-service-0000000000";
pub const CONNECTORS: &str = "test-token-of-the-connectors-service-000";
pub const RUN_WORKER: &str = "test-token-of-the-run-worker-service-000";
pub const KEY: [u8; 32] = [42; 32];
/// 2100-01-01: an access token that is not near its end, so a reading hands it out without renewing it (#247).
pub const FAR_EXPIRY_MS: i64 = 4_102_444_800_000;

pub fn setting(name: &str) -> String {
    if let Ok(value) = std::env::var(name) {
        return value;
    }
    let env_file = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../.env");
    let text = std::fs::read_to_string(env_file).unwrap_or_default();
    text.lines()
        .filter_map(|line| line.split_once('='))
        .find(|(key, _)| key.trim() == name)
        .map(|(_, value)| value.trim().to_string())
        .unwrap_or_else(|| panic!("{name} is missing: run `bun run infra:up` and set it in .env or the environment"))
}

pub struct TestVault {
    pub url: String,
    pub database: String,
    client: reqwest::Client,
    admin_url: String,
    server: tokio::task::JoinHandle<()>,
}

impl TestVault {
    pub async fn start() -> Self {
        Self::start_with(Providers::default()).await
    }

    /// A vault with OAuth clients, as a fake provider gives them.
    pub async fn start_with(providers: Providers) -> Self {
        Self::start_configured(providers, Vec::new()).await
    }

    /// #621: a vault that may reach the MCP servers at these hosts (`host:port`) over plain HTTP on this machine.
    pub async fn start_for_mcp(allowed_hosts: Vec<String>) -> Self {
        Self::start_configured(Providers::default(), allowed_hosts).await
    }

    async fn start_configured(providers: Providers, mcp_allowed_hosts: Vec<String>) -> Self {
        let admin_url = setting("TEST_DATABASE_ADMIN_URL");
        let database = format!("agora_credentials_test_{}", Uuid::new_v4().simple());
        let mut admin = sqlx::PgConnection::connect(&admin_url)
            .await
            .expect("connect to the test Postgres");
        sqlx::query(&format!("CREATE DATABASE {database}"))
            .execute(&mut admin)
            .await
            .expect("create database");
        admin.close().await.expect("close the admin connection");
        let config = Config {
            port: 0,
            database_url: database_url(&admin_url, &database),
            encryption_key: KEY,
            callers: vec![
                Caller {
                    service: Service::Api,
                    token: API.to_string(),
                },
                Caller {
                    service: Service::Connectors,
                    token: CONNECTORS.to_string(),
                },
                Caller {
                    service: Service::RunWorker,
                    token: RUN_WORKER.to_string(),
                },
            ],
            providers,
            mcp_allowed_hosts,
        };
        let vault = Arc::new(Vault::start(&config).await.expect("start the vault"));
        let app = agora_credentials::http::router(vault, config.callers.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("address"));
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Self {
            url,
            database,
            client: reqwest::Client::new(),
            admin_url,
            server,
        }
    }

    /// POSTs `body` with `token` (none when `None`) and returns the status and the JSON body.
    pub async fn post_as(&self, path: &str, body: &Value, token: Option<&str>) -> (u16, Value) {
        let mut request = self.client.post(format!("{}{path}", self.url)).json(body);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await.expect("request");
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    /// Stores a credential with the API's token and returns its id.
    pub async fn store(&self, workspace: &str, connection: &str, access: &str, refresh: &str) -> String {
        let (status, body) = self
            .post_as(
                "/v1/credentials",
                &store_body(workspace, connection, access, refresh),
                Some(API),
            )
            .await;
        assert_eq!(status, 201, "{body}");
        body["credential_id"].as_str().expect("credential id").to_string()
    }

    /// The access token as the Connectors read it: the status and the body.
    pub async fn read_token(&self, workspace: &str, credential: &str) -> (u16, Value) {
        self.post_as(
            "/v1/credentials/access-token",
            &json!({ "workspace_id": workspace, "credential_id": credential }),
            Some(CONNECTORS),
        )
        .await
    }

    /// Runs SQL on the test's database as the administrator, to read or break it on purpose.
    pub async fn admin(&self) -> sqlx::PgConnection {
        sqlx::PgConnection::connect(&database_url(&self.admin_url, &self.database))
            .await
            .expect("connect to the test's database")
    }
}

pub fn store_body(workspace: &str, connection: &str, access: &str, refresh: &str) -> Value {
    json!({
        "workspace_id": workspace,
        "connection_id": connection,
        "provider": "notion",
        "tokens": {
            "access_token": access,
            "refresh_token": refresh,
            "access_token_expires_at_ms": FAR_EXPIRY_MS,
        },
        "account": { "id": "notion-workspace-1", "name": "Acme", "email": "admin@acme.test" },
    })
}

/// #382: the body that keeps the token of a Tool's Connection: provider `mcp`, a token only, under the account named.
pub fn mcp_store_body(workspace: &str, connection: &str, token: &str) -> Value {
    json!({
        "workspace_id": workspace,
        "connection_id": connection,
        "provider": "mcp",
        "tokens": { "access_token": token, "refresh_token": null, "access_token_expires_at_ms": null },
        "account": { "id": "agora-bot@acme.test", "name": "agora-bot@acme.test", "email": null },
    })
}

/// postgres://user:password@host:port/postgres → the same server, another database.
fn database_url(admin_url: &str, database: &str) -> String {
    let (server, _) = admin_url
        .rsplit_once('/')
        .expect("TEST_DATABASE_ADMIN_URL ends with /<database>");
    format!("{server}/{database}")
}

pub fn workspace() -> String {
    format!("workspace_{}", Uuid::now_v7())
}

pub fn connection() -> String {
    format!("connection_{}", Uuid::now_v7())
}

impl Drop for TestVault {
    fn drop(&mut self) {
        self.server.abort();
        let (admin_url, database) = (self.admin_url.clone(), self.database.clone());
        // Drop cannot await: the cleanup runs on a thread with a runtime of its own.
        let cleanup = std::thread::spawn(move || {
            let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else {
                return;
            };
            runtime.block_on(async move {
                if let Ok(mut admin) = sqlx::PgConnection::connect(&admin_url).await {
                    let _ = sqlx::query(&format!("DROP DATABASE IF EXISTS {database} WITH (FORCE)"))
                        .execute(&mut admin)
                        .await;
                    let _ = admin.close().await;
                }
            });
        });
        let _ = cleanup.join();
    }
}
