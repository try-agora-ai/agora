//! A Core for one test, against the real Postgres and Qdrant (ADR-0007): its own database and its own Qdrant
//! collection, both dropped when the test ends. The addresses come from TEST_DATABASE_ADMIN_URL and TEST_QDRANT_URL,
//! read from the environment or from the repository's .env.

// Test code: `unwrap` and `expect` are allowed here (rust/clippy.toml), and not every test uses every helper.
#![cfg(test)]
#![allow(dead_code)]

pub mod held_delete;
pub mod slow_create;

use std::sync::Arc;
use std::time::Duration;

use agora_core::config::{
    Caller, Config, DEFAULT_INDEX_SWEEP_GRACE, DEFAULT_INDEX_SWEEP_INTERVAL, DEFAULT_MAX_DOCUMENT_TEXT_BYTES,
    DEFAULT_MAX_TABLE_ROWS, DEFAULT_QDRANT_CREATION_WAIT, EmbedderChoice,
};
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
    pub collection: String,
    collection_prefix: String,
    options: Options,
    client: reqwest::Client,
    admin_url: String,
    qdrant_url: String,
    server: tokio::task::JoinHandle<()>,
    /// #507: to run the sweep of the index by a direct call, without waiting for its period.
    core: Arc<Core>,
}

#[derive(Clone, Copy)]
pub struct Options {
    pub max_document_text_bytes: usize,
    pub max_table_rows: usize,
    pub qdrant_creation_wait: Duration,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            max_document_text_bytes: DEFAULT_MAX_DOCUMENT_TEXT_BYTES,
            max_table_rows: DEFAULT_MAX_TABLE_ROWS,
            qdrant_creation_wait: DEFAULT_QDRANT_CREATION_WAIT,
        }
    }
}

impl TestCore {
    pub async fn start() -> Self {
        Self::start_with(Options::default()).await
    }

    pub async fn start_with(options: Options) -> Self {
        Self::start_on(setting("TEST_QDRANT_URL"), options).await
    }

    /// A Core that reaches Qdrant through `qdrant_url`, a proxy in front of it; the helpers that read the index go
    /// straight to Qdrant.
    pub async fn start_through(qdrant_url: &str) -> Self {
        Self::start_on(qdrant_url.to_string(), Options::default()).await
    }

    async fn start_on(core_qdrant_url: String, options: Options) -> Self {
        let run = Uuid::new_v4().simple().to_string();
        let database = format!("agora_core_test_{run}");
        execute_as_admin(&format!("CREATE DATABASE {database}")).await;
        let embedder = FakeEmbedder::default();
        Self::serve(
            database,
            format!("test_{run}"),
            options,
            embedder.clone(),
            Arc::new(embedder),
            core_qdrant_url,
        )
        .await
    }

    /// Another Core on the same database, as after a restart with an embedder of another model: its collection is
    /// another one, dropped with it.
    pub async fn restart_with_model(&self, model: &'static str) -> Self {
        self.restart_with_model_through(model, &self.qdrant_url.clone()).await
    }

    /// Another Core on the same database and with the same model, under another collection prefix: its collection is
    /// another one, dropped with it.
    pub async fn restart_with_prefix(&self, collection_prefix: &str) -> Self {
        let embedder = FakeEmbedder::default();
        Self::serve(
            self.database.clone(),
            collection_prefix.to_string(),
            self.options,
            embedder.clone(),
            Arc::new(embedder),
            self.qdrant_url.clone(),
        )
        .await
    }

    /// As `restart_with_model`, with the new Core reaching Qdrant through `qdrant_url`, a proxy in front of it.
    pub async fn restart_with_model_through(&self, model: &'static str, qdrant_url: &str) -> Self {
        let embedder = FakeEmbedder::default();
        let renamed = Renamed {
            inner: embedder.clone(),
            model,
        };
        Self::serve(
            self.database.clone(),
            self.collection_prefix.clone(),
            self.options,
            embedder,
            Arc::new(renamed),
            qdrant_url.to_string(),
        )
        .await
    }

    async fn serve(
        database: String,
        collection_prefix: String,
        options: Options,
        embedder: FakeEmbedder,
        model: Arc<dyn Embedder>,
        core_qdrant_url: String,
    ) -> Self {
        let admin_url = setting("TEST_DATABASE_ADMIN_URL");
        let qdrant_url = setting("TEST_QDRANT_URL");
        let config = config(&database, &core_qdrant_url, &collection_prefix, options);
        let core = Arc::new(Core::start(&config, model).await.expect("start the core"));
        let collection = core.collection().to_string();
        let app = agora_core::http::router(Arc::clone(&core), config.callers.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("address"));
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Self {
            url,
            embedder,
            database,
            collection,
            collection_prefix,
            options,
            client: reqwest::Client::new(),
            admin_url,
            qdrant_url,
            server,
            core,
        }
    }

    /// #507: one round of the sweep of the index, for what was recorded or left pending longer than `grace` ago.
    pub async fn sweep(&self, grace: Duration) -> agora_core::service::Sweep {
        self.core.sweep_index(grace).await.expect("sweep the index")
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

    fn qdrant(&self) -> qdrant_client::Qdrant {
        qdrant_client::Qdrant::from_url(&self.qdrant_url)
            .skip_compatibility_check()
            .build()
            .expect("Qdrant client")
    }

    fn of_workspace(workspace: &str) -> qdrant_client::qdrant::Filter {
        qdrant_client::qdrant::Filter::must([qdrant_client::qdrant::Condition::matches(
            "workspace_id",
            workspace.to_string(),
        )])
    }

    /// The texts of every chunk the index holds for the workspace, sorted, to read what a search would hide.
    pub async fn indexed_texts(&self, workspace: &str) -> Vec<String> {
        let page = self
            .qdrant()
            .scroll(
                qdrant_client::qdrant::ScrollPointsBuilder::new(&self.collection)
                    .filter(Self::of_workspace(workspace))
                    .limit(1024)
                    .with_payload(true),
            )
            .await
            .expect("scroll the collection");
        let mut texts: Vec<String> = page
            .result
            .iter()
            .map(|point| {
                point
                    .payload
                    .get("text")
                    .and_then(|v| v.as_str())
                    .cloned()
                    .unwrap_or_default()
            })
            .collect();
        texts.sort();
        texts
    }

    /// #507: the key of every chunk the index holds for the workspace, sorted, one per chunk.
    pub async fn indexed_keys(&self, workspace: &str) -> Vec<String> {
        let page = self
            .qdrant()
            .scroll(
                qdrant_client::qdrant::ScrollPointsBuilder::new(&self.collection)
                    .filter(Self::of_workspace(workspace))
                    .limit(1024)
                    .with_payload(true),
            )
            .await
            .expect("scroll the collection");
        let mut keys: Vec<String> = page
            .result
            .iter()
            .map(|point| {
                point
                    .payload
                    .get("document_key")
                    .and_then(|v| v.as_str())
                    .cloned()
                    .unwrap_or_default()
            })
            .collect();
        keys.sort();
        keys
    }

    /// #507: the ids of the workspace's document rows, active and removed, by time: the keys of their chunks.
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

    /// #507: how many writes of the workspace are recorded and not yet published or taken out.
    pub async fn index_writes(&self, workspace: &str) -> i64 {
        let mut db = self.connect_as_admin().await;
        let count = sqlx::query_scalar("SELECT count(*) FROM index_write WHERE workspace_id = $1::uuid")
            .bind(workspace.trim_start_matches("workspace_"))
            .fetch_one(&mut db)
            .await
            .expect("count the recorded writes");
        db.close().await.expect("close the connection");
        count
    }

    /// Deletes every chunk of the workspace from the index, as a write that failed between the two stores could.
    pub async fn forget_indexed_chunks(&self, workspace: &str) {
        self.qdrant()
            .delete_points(
                qdrant_client::qdrant::DeletePointsBuilder::new(&self.collection)
                    .points(Self::of_workspace(workspace))
                    .wait(true),
            )
            .await
            .expect("delete the points");
    }

    /// Ends the Postgres connection that holds a document's lock, as a network failure or an administrator could: the
    /// lock goes with it. Returns how many connections were ended.
    pub async fn terminate_the_lock_holder(&self) -> i64 {
        let mut db = self.connect_as_admin().await;
        let ended: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM (SELECT pg_terminate_backend(pid, 5000) FROM pg_locks
             WHERE locktype = 'advisory' AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())) AS ended",
        )
        .fetch_one(&mut db)
        .await
        .expect("end the lock holder");
        db.close().await.expect("close the connection");
        ended
    }

    /// Takes the generation out of every chunk of the workspace, as the chunks a Core older than #323 wrote.
    pub async fn forget_generations(&self, workspace: &str) {
        self.qdrant()
            .delete_payload(
                qdrant_client::qdrant::DeletePayloadPointsBuilder::new(
                    &self.collection,
                    vec!["generation".to_string()],
                )
                .points_selector(Self::of_workspace(workspace))
                .wait(true),
            )
            .await
            .expect("delete the generations");
    }

    /// How many cleanups of removed documents wait for Qdrant, in every workspace of the test's database (#324).
    pub async fn pending_cleanups(&self) -> i64 {
        let mut db = self.connect_as_admin().await;
        let pending = sqlx::query_scalar("SELECT count(*) FROM pending_index_cleanup")
            .fetch_one(&mut db)
            .await
            .expect("count the pending cleanups");
        db.close().await.expect("close the connection");
        pending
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

fn config(database: &str, qdrant_url: &str, collection_prefix: &str, options: Options) -> Config {
    let admin_url = setting("TEST_DATABASE_ADMIN_URL");
    // postgres://user:password@host:port/postgres → the same server, the test's database.
    let (server, _) = admin_url
        .rsplit_once('/')
        .expect("TEST_DATABASE_ADMIN_URL ends with /<database>");
    Config {
        port: 0,
        database_url: format!("{server}/{database}"),
        qdrant_url: qdrant_url.to_string(),
        qdrant_api_key: None,
        collection_prefix: collection_prefix.to_string(),
        callers: vec![Caller {
            name: "api".to_string(),
            token: TOKEN.to_string(),
        }],
        max_document_text_bytes: options.max_document_text_bytes,
        max_table_rows: options.max_table_rows,
        qdrant_creation_wait: options.qdrant_creation_wait,
        embedder: EmbedderChoice::Fake,
        index_sweep_interval: DEFAULT_INDEX_SWEEP_INTERVAL,
        index_sweep_grace: DEFAULT_INDEX_SWEEP_GRACE,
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

pub fn qdrant_url() -> String {
    setting("TEST_QDRANT_URL")
}

/// Starts a Core, with a database of its own, against the Qdrant at `qdrant_url`, and returns how the start ended:
/// the name of its collection, then dropped, or the error.
pub async fn start(qdrant_url: &str) -> Result<String, String> {
    start_reading_indexes(qdrant_url)
        .await
        .map(|(collection, _)| collection)
}

/// Starts a Core as `start` does and returns, with the name of its collection, the payload keys Qdrant indexed in it,
/// sorted.
pub async fn start_reading_indexes(qdrant_url: &str) -> Result<(String, Vec<String>), String> {
    start_with_options(qdrant_url, Options::default()).await
}

/// Starts a Core as `start` does, waiting at most `creation_wait` for a creation whose client stopped waiting, and
/// returns the error the start ended with.
pub async fn start_error_within(qdrant_url: &str, creation_wait: Duration) -> String {
    let options = Options {
        qdrant_creation_wait: creation_wait,
        ..Options::default()
    };
    match start_with_options(qdrant_url, options).await {
        Ok(_) => panic!("the core started against {qdrant_url}"),
        Err(error) => error,
    }
}

async fn start_with_options(qdrant_url: &str, options: Options) -> Result<(String, Vec<String>), String> {
    let run = Uuid::new_v4().simple().to_string();
    let database = format!("agora_core_test_{run}");
    execute_as_admin(&format!("CREATE DATABASE {database}")).await;
    let config = config(&database, qdrant_url, &format!("test_{run}"), options);
    let embedder = FakeEmbedder::default();
    // The collection a failed start may have created before it failed.
    let collection = format!("{}_{}", config.collection_prefix, embedder.model());
    let started = Core::start(&config, Arc::new(embedder))
        .await
        .map(|core| core.collection().to_string())
        .map_err(|error| error.to_string());
    execute_as_admin(&format!("DROP DATABASE IF EXISTS {database} WITH (FORCE)")).await;
    let qdrant = qdrant_client::Qdrant::from_url(&setting("TEST_QDRANT_URL"))
        .skip_compatibility_check()
        .build()
        .expect("Qdrant client");
    let Ok(collection) = started else {
        if qdrant.collection_exists(&collection).await.expect("collection exists") {
            qdrant
                .delete_collection(&collection)
                .await
                .expect("drop the collection");
        }
        return started.map(|collection| (collection, Vec::new()));
    };
    let info = qdrant.collection_info(&collection).await.expect("collection info");
    let mut indexed: Vec<String> = info.result.expect("collection").payload_schema.into_keys().collect();
    indexed.sort();
    qdrant
        .delete_collection(&collection)
        .await
        .expect("drop the collection");
    Ok((collection, indexed))
}

/// Starts a Core as `start` does and returns the error the start ends with.
pub async fn start_error(qdrant_url: &str) -> String {
    match start(qdrant_url).await {
        Ok(_) => panic!("the core started against {qdrant_url}"),
        Err(error) => error,
    }
}

/// How a run of the service's binary ended.
pub struct BinaryRun {
    /// `None` when it was still running at the deadline, and was killed.
    pub succeeded: Option<bool>,
    pub stderr: String,
    /// The tables of its database when it ended: none if it stopped before the migrations.
    pub tables: i64,
}

/// Runs the service's binary with only `vars` in its environment, plus `CORE_DATABASE_URL` naming a database of its
/// own, dropped at the end, and waits at most 30 s for it to end.
pub async fn run_the_binary(vars: &[(&str, &str)]) -> BinaryRun {
    let database = format!("agora_core_test_{}", Uuid::new_v4().simple());
    execute_as_admin(&format!("CREATE DATABASE {database}")).await;
    let admin_url = setting("TEST_DATABASE_ADMIN_URL");
    let (server, _) = admin_url
        .rsplit_once('/')
        .expect("TEST_DATABASE_ADMIN_URL ends with /<database>");
    let database_url = format!("{server}/{database}");
    let mut child = std::process::Command::new(env!("CARGO_BIN_EXE_agora-core"))
        .env_clear()
        .envs(vars.iter().copied())
        .env("CORE_DATABASE_URL", &database_url)
        .stdout(std::process::Stdio::null())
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
        tables,
    }
}

/// The fake embedder under another model's name: the Core gives it a collection of its own.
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
        let (qdrant_url, collection) = (self.qdrant_url.clone(), self.collection.clone());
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
                if let Ok(qdrant) = qdrant_client::Qdrant::from_url(&qdrant_url)
                    .skip_compatibility_check()
                    .build()
                {
                    let _ = qdrant.delete_collection(collection).await;
                }
            });
        });
        let _ = cleanup.join();
    }
}
