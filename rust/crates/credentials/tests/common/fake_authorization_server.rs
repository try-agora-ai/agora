//! A fake remote MCP server and its authorization server on the network (#621): the protected resource's metadata
//! (RFC 9728), the authorization server's (RFC 8414) and the dynamic registration of a client (RFC 7591). It counts
//! the registrations and keeps what each one asked for.

#![allow(dead_code)]

use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Value, json};

#[derive(Clone, Default)]
pub struct Options {
    /// The authorization server the resource names, instead of this one.
    pub authorization_server: Option<String>,
    /// The registration endpoint the metadata names, instead of this one's; `Some("")` names none.
    pub registration_endpoint: Option<String>,
    /// Leaves S256 out of `code_challenge_methods_supported`.
    pub without_s256: bool,
    /// Pads the authorization server's metadata with this many bytes.
    pub metadata_padding: usize,
    /// The length of each client id handed out, instead of a short one.
    pub client_id_length: Option<usize>,
    /// A prefix for each client secret handed out, to look for it in the vault's output.
    pub secret_prefix: String,
}

#[derive(Default)]
struct Inner {
    options: Options,
    url: String,
    registrations: Vec<Value>,
}

type Shared = Arc<Mutex<Inner>>;

#[derive(Clone)]
pub struct FakeAuthorizationServer {
    pub url: String,
    inner: Shared,
    server: Arc<tokio::task::JoinHandle<()>>,
}

impl FakeAuthorizationServer {
    pub async fn start(options: Options) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("address"));
        let inner = Arc::new(Mutex::new(Inner {
            options,
            url: url.clone(),
            registrations: Vec::new(),
        }));
        let app = Router::new()
            .route("/.well-known/oauth-protected-resource/mcp", get(resource_metadata))
            .route("/.well-known/oauth-authorization-server", get(server_metadata))
            .route("/register", post(register))
            .with_state(inner.clone());
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Self {
            url,
            inner,
            server: Arc::new(server),
        }
    }

    /// `host:port`, as the vault's allowed hosts name it.
    pub fn host(&self) -> String {
        self.url.trim_start_matches("http://").to_string()
    }

    /// The MCP server's address.
    pub fn server_url(&self) -> String {
        format!("{}/mcp", self.url)
    }

    /// The body of each registration, in order.
    pub fn registrations(&self) -> Vec<Value> {
        self.inner.lock().expect("state").registrations.clone()
    }
}

impl Drop for FakeAuthorizationServer {
    fn drop(&mut self) {
        if Arc::strong_count(&self.server) == 1 {
            self.server.abort();
        }
    }
}

async fn resource_metadata(State(inner): State<Shared>) -> Json<Value> {
    let inner = inner.lock().expect("state");
    let server = inner
        .options
        .authorization_server
        .clone()
        .unwrap_or_else(|| inner.url.clone());
    Json(json!({
        "resource": format!("{}/mcp", inner.url),
        "authorization_servers": [server],
        "scopes_supported": ["read", "write"],
    }))
}

async fn server_metadata(State(inner): State<Shared>) -> Json<Value> {
    let inner = inner.lock().expect("state");
    let url = &inner.url;
    let methods = if inner.options.without_s256 {
        ["plain"]
    } else {
        ["S256"]
    };
    let mut metadata = json!({
        "issuer": url,
        "authorization_endpoint": format!("{url}/authorize"),
        "token_endpoint": format!("{url}/token"),
        "registration_endpoint": format!("{url}/register"),
        "code_challenge_methods_supported": methods,
        "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
    });
    if inner.options.metadata_padding > 0 {
        metadata["padding"] = json!("x".repeat(inner.options.metadata_padding));
    }
    match inner.options.registration_endpoint.as_deref() {
        Some("") => {
            metadata
                .as_object_mut()
                .expect("object")
                .remove("registration_endpoint");
        }
        Some(endpoint) => metadata["registration_endpoint"] = json!(endpoint),
        None => {}
    }
    Json(metadata)
}

async fn register(State(inner): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let mut inner = inner.lock().expect("state");
    inner.registrations.push(body.clone());
    let number = inner.registrations.len();
    let client_id = match inner.options.client_id_length {
        Some(length) => "c".repeat(length),
        None => format!("dynamic-client-{number}"),
    };
    Json(json!({
        "client_id": client_id,
        "client_secret": format!("{}secret-{number}", inner.options.secret_prefix),
        "token_endpoint_auth_method": body["token_endpoint_auth_method"],
        "redirect_uris": body["redirect_uris"],
    }))
}
