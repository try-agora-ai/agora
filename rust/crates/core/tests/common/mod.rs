//! A Core for one test, against the real Postgres with pgvector (ADR-0007, ADR-0128): its own database, dropped when
//! the test ends. The address comes from TEST_DATABASE_ADMIN_URL, read from the environment or from the repository's
//! .env.

// Test code: `unwrap` and `expect` are allowed here (rust/clippy.toml), and not every test uses every helper.
#![cfg(test)]
#![allow(dead_code)]

use std::sync::Arc;
use std::time::Duration;

use agora_core::config::{Caller, Config, DEFAULT_MAX_DOCUMENT_TEXT_BYTES, DEFAULT_MAX_TABLE_ROWS, EmbedderChoice};
use agora_core::embedder::{BoxFuture, EmbedError, Embedder, Embeddings, FakeEmbedder};
use agora_core::service::Core;
use serde_json::{Value, json};
use sqlx::Connection;
use uuid::Uuid;

pub const TOKEN: &str = "test-token-of-the-api-service-0000000000";

fn setting(name: &str) -> String {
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

pub struct TestCore {
    pub url: String,
    pub embedder: FakeEmbedder,
    pub database: String,
    options: Options,
    client: reqwest::Client,
    admin_url: String,
    server: tokio::task::JoinHandle<()>,
}

#[derive(Clone, Copy)]
pub struct Options {
    pub max_document_text_bytes: usize,
    pub max_table_rows: usize,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            max_document_text_bytes: DEFAULT_MAX_DOCUMENT_TEXT_BYTES,
            max_table_rows: DEFAULT_MAX_TABLE_ROWS,
        }
    }
}

impl TestCore {
    pub async fn start() -> Self {
        Self::start_with(Options::default()).await
    }

    pub async fn start_with(options: Options) -> Self {
        let database = format!("agora_core_test_{}", Uuid::new_v4().simple());
        execute_as_admin(&format!("CREATE DATABASE {database}")).await;
        let embedder = FakeEmbedder::default();
        Self::serve(database, options, embedder.clone(), Arc::new(embedder)).await
    }

    /// Another Core on the same database, as after a restart with an embedder of another model, of the fake's
    /// dimension: its vectors do not compare with the others, and its search reads only its own.
    pub async fn restart_with_model(&self, model: &'static str) -> Self {
        let embedder = FakeEmbedder::default();
        let renamed = Renamed {
            inner: embedder.clone(),
            model,
        };
        Self::serve(self.database.clone(), self.options, embedder, Arc::new(renamed)).await
    }

    async fn serve(database: String, options: Options, embedder: FakeEmbedder, model: Arc<dyn Embedder>) -> Self {
        let admin_url = setting("TEST_DATABASE_ADMIN_URL");
        let config = config(&database, options);
        let core = Arc::new(Core::start(&config, model).await.expect("start the core"));
        let app = agora_core::http::router(core, config.callers.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("address"));
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Self {
            url,
            embedder,
            database,
            options,
            client: reqwest::Client::new(),
            admin_url,
            server,
        }
    }

    /// POSTs `body` with the caller's token and returns the status and the JSON body.
    pub async fn post(&self, path: &str, body: &Value) -> (u16, Value) {
        self.post_as(path, body, Some(TOKEN)).await
    }

    /// POSTs `body` with the caller's token and the `headers`, as a caller that carries its trace does.
    pub async fn post_with(&self, path: &str, body: &Value, headers: &[(&str, &str)]) -> (u16, Value) {
        let mut request = self
            .client
            .post(format!("{}{path}", self.url))
            .bearer_auth(TOKEN)
            .json(body);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let response = request.send().await.expect("request");
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    /// Without a token, with the caller's `headers`: the status the Core answers.
    pub async fn post_unauthenticated_with(&self, path: &str, body: &Value, headers: &[(&str, &str)]) -> u16 {
        let mut request = self.client.post(format!("{}{path}", self.url)).json(body);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        request.send().await.expect("request").status().as_u16()
    }

    pub async fn post_as(&self, path: &str, body: &Value, token: Option<&str>) -> (u16, Value) {
        let mut request = self.client.post(format!("{}{path}", self.url)).json(body);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await.expect("request");
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    pub async fn data_source(&self, workspace: &str, external_id: &str) -> String {
        let (status, body) = self
            .post(
                "/v1/data-sources",
                &json!({ "workspace_id": workspace, "external_id": external_id, "name": external_id, "kind": "notion" }),
            )
            .await;
        assert!(status == 200 || status == 201, "{status} {body}");
        body["data_source_id"].as_str().expect("data source id").to_string()
    }

    /// Writes a document of one section; `parents` starts with `document_id`.
    pub async fn upsert(
        &self,
        workspace: &str,
        data_source: &str,
        document_id: &str,
        parents: &[&str],
        text: &str,
    ) -> Value {
        let (status, body) = self
            .post(
                "/v1/documents",
                &document(
                    workspace,
                    data_source,
                    document_id,
                    parents,
                    &[json!({ "level": 0, "content": text })],
                ),
            )
            .await;
        assert_eq!(status, 200, "{body}");
        body
    }

    /// POSTs a file's bytes to the extraction of `kind` and returns the status and the JSON body.
    pub async fn extract(&self, kind: &str, bytes: &[u8]) -> (u16, Value) {
        let response = self
            .client
            .post(format!("{}/v1/extract?kind={kind}", self.url))
            .bearer_auth(TOKEN)
            .header("content-type", "application/octet-stream")
            .body(bytes.to_vec())
            .send()
            .await
            .expect("request");
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    /// The texts of the chunks a search returns.
    pub async fn search(&self, query: &str, workspace: &str, slices: Value) -> Vec<String> {
        self.search_top(query, 20, workspace, slices).await
    }

    /// The texts of the chunks a search for the `top_k` nearest returns.
    pub async fn search_top(&self, query: &str, top_k: u32, workspace: &str, slices: Value) -> Vec<String> {
        let (status, body) = self
            .post(
                "/v1/search",
                &json!({ "query": query, "top_k": top_k, "filter": { "workspace_id": workspace, "slices": slices } }),
            )
            .await;
        assert_eq!(status, 200, "{body}");
        body["chunks"]
            .as_array()
            .expect("chunks")
            .iter()
            .map(|c| c["text"].as_str().unwrap_or("").to_string())
            .collect()
    }

    /// A connection to the test's database as the administrator, to read what the Core's API does not show.
    pub async fn connect_as_admin(&self) -> sqlx::PgConnection {
        let (server, _) = self.admin_url.rsplit_once('/').expect("admin URL");
        sqlx::PgConnection::connect(&format!("{server}/{}", self.database))
            .await
            .expect("connect to the test's database")
    }

    /// The texts of every chunk the index holds for the workspace, sorted, to read what a search would not show.
    pub async fn indexed_texts(&self, workspace: &str) -> Vec<String> {
        let mut db = self.connect_as_admin().await;
        let texts = sqlx::query_scalar("SELECT text FROM chunk WHERE workspace_id = $1::uuid ORDER BY text")
            .bind(workspace.trim_start_matches("workspace_"))
            .fetch_all(&mut db)
            .await
            .expect("read the chunks");
        db.close().await.expect("close the connection");
        texts
    }

    /// The document key of every chunk the index holds for the workspace, sorted, one per chunk.
    pub async fn indexed_keys(&self, workspace: &str) -> Vec<String> {
        let mut db = self.connect_as_admin().await;
        let keys = sqlx::query_scalar("SELECT document_id::text FROM chunk WHERE workspace_id = $1::uuid ORDER BY 1")
            .bind(workspace.trim_start_matches("workspace_"))
            .fetch_all(&mut db)
            .await
            .expect("read the chunks' keys");
        db.close().await.expect("close the connection");
        keys
    }

    /// The ids of the workspace's document rows, active and removed, by time: the keys of their chunks.
    pub async fn document_keys(&self, workspace: &str) -> Vec<String> {
        let mut db = self.connect_as_admin().await;
        let keys = sqlx::query_scalar("SELECT id::text FROM document WHERE workspace_id = $1::uuid ORDER BY id")
            .bind(workspace.trim_start_matches("workspace_"))
            .fetch_all(&mut db)
            .await
            .expect("read the document keys");
        db.close().await.expect("close the connection");
        keys
    }

    /// Deletes every chunk of the workspace, as the move from the former index left each document (ADR-0128).
    pub async fn forget_indexed_chunks(&self, workspace: &str) {
        self.execute_as_admin(&format!(
            "DELETE FROM chunk WHERE workspace_id = '{}'",
            workspace.trim_start_matches("workspace_")
        ))
        .await;
    }

    /// Runs SQL on the test's database as the administrator, to break it on purpose.
    pub async fn execute_as_admin(&self, sql: &str) {
        let (server, _) = self.admin_url.rsplit_once('/').expect("admin URL");
        let mut db = sqlx::PgConnection::connect(&format!("{server}/{}", self.database))
            .await
            .expect("connect to the test's database");
        sqlx::raw_sql(sql).execute(&mut db).await.expect("run the SQL");
        db.close().await.expect("close the connection");
    }
}

fn config(database: &str, options: Options) -> Config {
    let admin_url = setting("TEST_DATABASE_ADMIN_URL");
    // postgres://user:password@host:port/postgres → the same server, the test's database.
    let (server, _) = admin_url
        .rsplit_once('/')
        .expect("TEST_DATABASE_ADMIN_URL ends with /<database>");
    Config {
        port: 0,
        database_url: format!("{server}/{database}"),
        callers: vec![Caller {
            name: "api".to_string(),
            token: TOKEN.to_string(),
        }],
        max_document_text_bytes: options.max_document_text_bytes,
        max_table_rows: options.max_table_rows,
        embedder: EmbedderChoice::Fake,
    }
}

/// Runs SQL on the administrator's database of the test Postgres.
async fn execute_as_admin(sql: &str) {
    let mut admin = sqlx::PgConnection::connect(&setting("TEST_DATABASE_ADMIN_URL"))
        .await
        .expect("connect to the test Postgres");
    sqlx::query(sql).execute(&mut admin).await.expect("run the SQL");
    admin.close().await.expect("close the admin connection");
}

/// How a run of the service's binary ended.
pub struct BinaryRun {
    /// `None` when it was still running at the deadline, and was killed.
    pub succeeded: Option<bool>,
    pub stderr: String,
    /// Its JSON log lines.
    pub stdout: String,
    /// The tables of its database when it ended: none if it stopped before the migrations.
    pub tables: i64,
}

/// Runs the service's binary with only `vars` in its environment, plus `CORE_DATABASE_URL` naming a database of its
/// own, dropped at the end, and waits at most 30 s for it to end.
pub async fn run_the_binary(vars: &[(&str, &str)]) -> BinaryRun {
    run_the_binary_after(&[], vars).await
}

/// As `run_the_binary`, with the statements of `prepare` run first on its database, as its administrator.
pub async fn run_the_binary_after(prepare: &[&str], vars: &[(&str, &str)]) -> BinaryRun {
    let database = format!("agora_core_test_{}", Uuid::new_v4().simple());
    execute_as_admin(&format!("CREATE DATABASE {database}")).await;
    let admin_url = setting("TEST_DATABASE_ADMIN_URL");
    let (server, _) = admin_url
        .rsplit_once('/')
        .expect("TEST_DATABASE_ADMIN_URL ends with /<database>");
    let database_url = format!("{server}/{database}");
    if !prepare.is_empty() {
        let mut db = sqlx::PgConnection::connect(&database_url)
            .await
            .expect("connect to the binary's database");
        for statement in prepare {
            sqlx::query(statement)
                .execute(&mut db)
                .await
                .expect("prepare the database");
        }
        db.close().await.expect("close the connection");
    }
    let mut child = std::process::Command::new(env!("CARGO_BIN_EXE_agora-core"))
        .env_clear()
        .envs(vars.iter().copied())
        .env("CORE_DATABASE_URL", &database_url)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .expect("start the binary");
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    let succeeded = loop {
        if let Some(status) = child.try_wait().expect("wait for the binary") {
            break Some(status.success());
        }
        if tokio::time::Instant::now() >= deadline {
            child.kill().expect("kill the binary");
            child.wait().expect("reap the binary");
            break None;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    let mut stderr = String::new();
    std::io::Read::read_to_string(&mut child.stderr.take().expect("stderr"), &mut stderr).expect("read stderr");
    let mut stdout = String::new();
    std::io::Read::read_to_string(&mut child.stdout.take().expect("stdout"), &mut stdout).expect("read stdout");
    let mut db = sqlx::PgConnection::connect(&database_url)
        .await
        .expect("connect to the binary's database");
    let tables = sqlx::query_scalar("SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")
        .fetch_one(&mut db)
        .await
        .expect("count the tables");
    db.close().await.expect("close the connection");
    execute_as_admin(&format!("DROP DATABASE IF EXISTS {database} WITH (FORCE)")).await;
    BinaryRun {
        succeeded,
        stderr,
        stdout,
        tables,
    }
}

/// The fake embedder under another model's name: its vectors are another model's to the Core.
struct Renamed {
    inner: FakeEmbedder,
    model: &'static str,
}

impl Embedder for Renamed {
    fn model(&self) -> &str {
        self.model
    }

    fn dimensions(&self) -> u64 {
        self.inner.dimensions()
    }

    fn embed<'a>(&'a self, texts: &'a [String]) -> BoxFuture<'a, Result<Embeddings, EmbedError>> {
        self.inner.embed(texts)
    }
}

pub fn document(workspace: &str, data_source: &str, document_id: &str, parents: &[&str], sections: &[Value]) -> Value {
    json!({
        "workspace_id": workspace,
        "data_source_id": data_source,
        "document_id": document_id,
        "title": format!("Title of {document_id}"),
        "parents": parents,
        "source_url": format!("https://example.test/{document_id}"),
        "kind": "notion_page",
        "sections": sections,
        "updated_at_ms": 1_760_000_000_000_i64,
    })
}

pub fn workspace() -> String {
    format!("workspace_{}", Uuid::now_v7())
}

impl Drop for TestCore {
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
