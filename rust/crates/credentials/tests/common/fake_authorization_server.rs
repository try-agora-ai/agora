//! A fake remote MCP server and its authorization server on the network (#621): the protected resource's metadata
//! (RFC 9728), the authorization server's (RFC 8414) and the dynamic registration of a client (RFC 7591). It counts
//! the registrations and keeps what each one asked for. Its token endpoint (#628) takes a code only with the verifier
//! of the challenge it was approved with, and any grant only with the MCP server as the `resource` (RFC 8707).

#![allow(dead_code)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Form, Json, Router};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// Where the resource's metadata is.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum MetadataAt {
    /// At the well-known address with the server's path.
    #[default]
    Path,
    /// The address with the path answers this status; the one at the root has the metadata.
    RootAfter(u16),
    /// Only at the address the server's 401 names in `WWW-Authenticate`.
    Header,
}

/// The access tokens handed out.
#[derive(Clone, Default, PartialEq, Eq)]
pub enum TokenKind {
    #[default]
    Opaque,
    /// A JWT with this audience, or without one.
    Jwt(Option<String>),
    /// A JWT for this MCP server.
    JwtForThisServer,
}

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
    pub metadata_at: MetadataAt,
    pub token_kind: TokenKind,
    /// A prefix for each code and token handed out.
    pub token_prefix: String,
}

#[derive(Default)]
struct Inner {
    options: Options,
    url: String,
    registrations: Vec<Value>,
    /// Each code, and the challenge and return address it was approved with.
    codes: HashMap<String, (String, String)>,
    /// Each refresh token, and whether the person revoked it.
    refresh_tokens: HashMap<String, bool>,
    /// The client of each call to the token endpoint, in order.
    token_clients: Vec<String>,
    /// The client secret of each call to the token endpoint, as the server read it.
    token_secrets: Vec<Option<String>>,
    issued: usize,
    refreshes: usize,
    refresh_delay: Duration,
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
            ..Inner::default()
        }));
        let app = Router::new()
            .route("/mcp", get(protected))
            .route("/.well-known/oauth-protected-resource/mcp", get(resource_metadata))
            .route("/.well-known/oauth-protected-resource", get(root_resource_metadata))
            .route("/hinted/resource-metadata", get(hinted_resource_metadata))
            .route("/token", post(token))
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
        self.lock().registrations.clone()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().expect("state")
    }

    /// The person approves at the address the vault built: the code it sends back.
    pub fn approve(&self, authorization_url: &str) -> String {
        let url = reqwest::Url::parse(authorization_url).expect("address");
        let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
        self.approve_with(&query["code_challenge"], &query["redirect_uri"])
    }

    /// A code approved with this challenge, as if another authorization had asked for it.
    pub fn approve_with(&self, challenge: &str, redirect_uri: &str) -> String {
        let mut inner = self.lock();
        inner.issued += 1;
        let code = format!("{}code-{}", inner.options.token_prefix, inner.issued);
        inner
            .codes
            .insert(code.clone(), (challenge.to_string(), redirect_uri.to_string()));
        code
    }

    pub fn token_clients(&self) -> Vec<String> {
        self.lock().token_clients.clone()
    }

    pub fn token_secrets(&self) -> Vec<Option<String>> {
        self.lock().token_secrets.clone()
    }

    /// The renewals asked for, taken or refused.
    pub fn refreshes(&self) -> usize {
        self.lock().refreshes
    }

    /// Each renewal waits this long before it answers.
    pub fn set_refresh_delay(&self, delay: Duration) {
        self.lock().refresh_delay = delay;
    }

    /// The person revokes the access: no refresh token works any more.
    pub fn revoke(&self) {
        for revoked in self.lock().refresh_tokens.values_mut() {
            *revoked = true;
        }
    }
}

impl Drop for FakeAuthorizationServer {
    fn drop(&mut self) {
        if Arc::strong_count(&self.server) == 1 {
            self.server.abort();
        }
    }
}

/// The MCP server, to a call without a token: 401, naming its metadata when it is only there.
async fn protected(State(inner): State<Shared>) -> Response {
    let inner = inner.lock().expect("state");
    let challenge = match inner.options.metadata_at {
        MetadataAt::Header => format!(r#"Bearer resource_metadata="{}/hinted/resource-metadata""#, inner.url),
        _ => "Bearer".to_string(),
    };
    (StatusCode::UNAUTHORIZED, [(header::WWW_AUTHENTICATE, challenge)]).into_response()
}

async fn resource_metadata(State(inner): State<Shared>) -> Response {
    let at = inner.lock().expect("state").options.metadata_at;
    match at {
        MetadataAt::Path => metadata_of_resource(&inner).into_response(),
        MetadataAt::RootAfter(status) => StatusCode::from_u16(status).expect("status").into_response(),
        MetadataAt::Header => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn root_resource_metadata(State(inner): State<Shared>) -> Response {
    let at = inner.lock().expect("state").options.metadata_at;
    match at {
        MetadataAt::RootAfter(_) => metadata_of_resource(&inner).into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn hinted_resource_metadata(State(inner): State<Shared>) -> Response {
    let at = inner.lock().expect("state").options.metadata_at;
    match at {
        MetadataAt::Header => metadata_of_resource(&inner).into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

fn metadata_of_resource(inner: &Shared) -> Json<Value> {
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

fn oauth_error(status: StatusCode, error: &str) -> Response {
    (status, Json(json!({ "error": error }))).into_response()
}

/// The client of a call to the token endpoint: in Basic authentication, or else in the form.
/// The client of a call to the token endpoint and its secret: in Basic authentication, each form-urlencoded as RFC 6749
/// §2.3.1 asks, or else in the form.
fn client_of(headers: &HeaderMap, params: &HashMap<String, String>) -> Option<(String, Option<String>)> {
    let basic = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Basic "))
        .and_then(|encoded| STANDARD.decode(encoded).ok())
        .and_then(|decoded| String::from_utf8(decoded).ok())
        .and_then(|pair| {
            let (id, secret) = pair.split_once(':')?;
            Some((form_decode(id)?, Some(form_decode(secret)?)))
        });
    basic.or_else(|| Some((params.get("client_id")?.clone(), params.get("client_secret").cloned())))
}

fn form_decode(text: &str) -> Option<String> {
    let bytes = text.replace('+', " ").into_bytes();
    let mut decoded = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = std::str::from_utf8(bytes.get(index + 1..index + 3)?).ok()?;
            decoded.push(u8::from_str_radix(hex, 16).ok()?);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(decoded).ok()
}

async fn token(
    State(inner): State<Shared>,
    headers: HeaderMap,
    Form(params): Form<HashMap<String, String>>,
) -> Response {
    let delay = {
        let mut inner = inner.lock().expect("state");
        let Some(client) = client_of(&headers, &params) else {
            return oauth_error(StatusCode::UNAUTHORIZED, "invalid_client");
        };
        inner.token_clients.push(client.0);
        inner.token_secrets.push(client.1);
        if params.get("resource") != Some(&format!("{}/mcp", inner.url)) {
            return oauth_error(StatusCode::BAD_REQUEST, "invalid_target");
        }
        let param = |name: &str| params.get(name).cloned().unwrap_or_default();
        match param("grant_type").as_str() {
            "authorization_code" => {
                let verifier = param("code_verifier");
                let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
                match inner.codes.remove(&param("code")) {
                    Some((expected, redirect)) if expected == challenge && redirect == param("redirect_uri") => {
                        return issue(&mut inner);
                    }
                    _ => return oauth_error(StatusCode::BAD_REQUEST, "invalid_grant"),
                }
            }
            "refresh_token" => {
                inner.refreshes += 1;
                if inner.refresh_tokens.get(&param("refresh_token")) != Some(&false) {
                    return oauth_error(StatusCode::BAD_REQUEST, "invalid_grant");
                }
                inner.refresh_delay
            }
            _ => return oauth_error(StatusCode::BAD_REQUEST, "unsupported_grant_type"),
        }
    };
    tokio::time::sleep(delay).await;
    issue(&mut inner.lock().expect("state"))
}

/// New tokens: an access token of the kind the options say, and a refresh token.
fn issue(inner: &mut Inner) -> Response {
    inner.issued += 1;
    let (prefix, number) = (inner.options.token_prefix.clone(), inner.issued);
    let access = match &inner.options.token_kind {
        TokenKind::Opaque => format!("{prefix}access-{number}"),
        kind @ (TokenKind::Jwt(_) | TokenKind::JwtForThisServer) => {
            let audience = match kind {
                TokenKind::Jwt(audience) => audience.clone(),
                _ => Some(format!("{}/mcp", inner.url)),
            };
            let mut claims = json!({ "sub": format!("{prefix}person"), "jti": number });
            if let Some(audience) = audience {
                claims["aud"] = json!(audience);
            }
            let part = |value: Value| URL_SAFE_NO_PAD.encode(value.to_string());
            format!("{}.{}.signature", part(json!({ "alg": "none" })), part(claims))
        }
    };
    let refresh = format!("{prefix}refresh-{number}");
    inner.refresh_tokens.insert(refresh.clone(), false);
    Json(json!({
        "access_token": access, "token_type": "Bearer", "expires_in": 3600, "refresh_token": refresh,
    }))
    .into_response()
}
