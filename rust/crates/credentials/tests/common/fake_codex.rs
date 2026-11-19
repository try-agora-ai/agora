//! #1165: a fake ChatGPT sign-in on the network, as the Codex CLI meets it: the device code (`usercode`), its polling
//! (`token`, pending until the test approves or denies), the exchange of the authorization code and the renewal at
//! `/oauth/token`. The access tokens are JWTs whose claims carry the ChatGPT account, as the real ones do; the id token
//! carries the email. It counts the polls and the renewals, and can hold a renewal so two readers meet on the lock.

#![allow(dead_code)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use agora_credentials::config::CodexClient;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Form, Json, Router};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use tokio::sync::oneshot;
use uuid::Uuid;

pub const CLIENT_ID: &str = "fake-codex-client-id";

#[derive(Clone, Debug)]
pub struct Account {
    pub id: String,
    pub email: String,
}

enum Decision {
    Pending,
    Approved(Account),
    Denied,
}

struct Device {
    user_code: String,
    decision: Decision,
}

#[derive(Default)]
struct Inner {
    base_url: String,
    interval: String,
    devices: HashMap<String, Device>,
    /// Authorization code → its verifier and the account it was approved as.
    codes: HashMap<String, (String, Account)>,
    /// Refresh token → the account, and whether it was revoked.
    refresh_tokens: HashMap<String, (Account, bool)>,
    expires_in: i64,
    polls: usize,
    refreshes: usize,
    /// Exchanges of an authorization code asked, answered or not.
    exchanges: usize,
    token_prefix: String,
    /// The next poll answers `slow_down`.
    slow_down_next: bool,
    /// The next poll answers this status and body instead (429, an `expired_token`, a 503).
    next_poll_answer: Option<(u16, Value)>,
    /// The next call to `/oauth/token` answers 503 without looking at it.
    token_down_next: bool,
    /// The next call to `/oauth/token` answers this status and body instead.
    next_token_answer: Option<(u16, Value)>,
    /// The next exchange of a code says it arrived on the first and waits on the second before it answers.
    held_exchange: Option<(oneshot::Sender<()>, oneshot::Receiver<()>)>,
    /// The token answers leave out `expires_in`, as the CLI's own test fixture does; the JWT's `exp` says it.
    omit_expires_in: bool,
    /// The exchange answers without a refresh token.
    omit_refresh_token: bool,
    /// A renewal of a revoked refresh token answers 401 `refresh_token_invalidated`, as the real one does.
    revoked_with_401: bool,
    held_refresh: Option<(oneshot::Sender<()>, oneshot::Receiver<()>)>,
}

pub struct HeldRefresh {
    arrived: oneshot::Receiver<()>,
    release: oneshot::Sender<()>,
}

impl HeldRefresh {
    pub async fn arrived(&mut self) {
        (&mut self.arrived).await.expect("the held renewal arrives");
    }

    pub fn release(self) {
        let _ = self.release.send(());
    }
}

#[derive(Clone)]
pub struct FakeCodex {
    pub url: String,
    inner: Arc<Mutex<Inner>>,
    server: Arc<tokio::task::JoinHandle<()>>,
}

impl FakeCodex {
    pub async fn start() -> Self {
        let inner = Arc::new(Mutex::new(Inner {
            interval: "0".to_string(),
            expires_in: 3600,
            token_prefix: "codex".to_string(),
            ..Inner::default()
        }));
        let app = Router::new()
            .route("/api/accounts/deviceauth/usercode", post(usercode))
            .route("/api/accounts/deviceauth/token", post(device_token))
            .route("/oauth/token", post(oauth_token))
            .with_state(inner.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("address"));
        inner.lock().expect("state").base_url = url.clone();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Self {
            url,
            inner,
            server: Arc::new(server),
        }
    }

    pub fn client(&self) -> CodexClient {
        CodexClient {
            client_id: CLIENT_ID.to_string(),
            base_url: self.url.clone(),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().expect("the fake Codex's state")
    }

    /// The person enters `user_code` and approves as `account`.
    pub fn approve(&self, user_code: &str, account: Account) {
        self.decide(user_code, Decision::Approved(account));
    }

    pub fn deny(&self, user_code: &str) {
        self.decide(user_code, Decision::Denied);
    }

    fn decide(&self, user_code: &str, decision: Decision) {
        let mut inner = self.lock();
        let device = inner
            .devices
            .values_mut()
            .find(|device| device.user_code == user_code)
            .expect("a device with this user code");
        device.decision = decision;
    }

    pub fn set_interval(&self, seconds: &str) {
        self.lock().interval = seconds.to_string();
    }

    pub fn set_expires_in(&self, seconds: i64) {
        self.lock().expires_in = seconds;
    }

    /// Every token handed out starts with `prefix`, to look for it in the vault's output.
    pub fn set_token_prefix(&self, prefix: &str) {
        self.lock().token_prefix = prefix.to_string();
    }

    pub fn slow_down_next(&self) {
        self.lock().slow_down_next = true;
    }

    pub fn answer_next_poll(&self, status: u16, body: Value) {
        self.lock().next_poll_answer = Some((status, body));
    }

    pub fn token_down_next(&self) {
        self.lock().token_down_next = true;
    }

    pub fn answer_next_token(&self, status: u16, body: Value) {
        self.lock().next_token_answer = Some((status, body));
    }

    pub fn hold_next_exchange(&self) -> HeldRefresh {
        let (arrived_tx, arrived_rx) = oneshot::channel();
        let (release_tx, release_rx) = oneshot::channel();
        self.lock().held_exchange = Some((arrived_tx, release_rx));
        HeldRefresh {
            arrived: arrived_rx,
            release: release_tx,
        }
    }

    pub fn omit_expires_in(&self) {
        self.lock().omit_expires_in = true;
    }

    pub fn omit_refresh_token(&self) {
        self.lock().omit_refresh_token = true;
    }

    pub fn revoke_with_401(&self) {
        self.lock().revoked_with_401 = true;
    }

    /// The person revokes every refresh token handed out.
    pub fn revoke_all(&self) {
        for entry in self.lock().refresh_tokens.values_mut() {
            entry.1 = true;
        }
    }

    pub fn polls(&self) -> usize {
        self.lock().polls
    }

    pub fn refreshes(&self) -> usize {
        self.lock().refreshes
    }

    pub fn exchanges(&self) -> usize {
        self.lock().exchanges
    }

    pub fn hold_next_refresh(&self) -> HeldRefresh {
        let (arrived_tx, arrived_rx) = oneshot::channel();
        let (release_tx, release_rx) = oneshot::channel();
        self.lock().held_refresh = Some((arrived_tx, release_rx));
        HeldRefresh {
            arrived: arrived_rx,
            release: release_tx,
        }
    }
}

/// An unsigned JWT with `claims`, as the vault reads them (it does not check the signature of what came over TLS).
pub fn jwt(claims: &Value) -> String {
    let encode = |value: &Value| URL_SAFE_NO_PAD.encode(value.to_string());
    format!("{}.{}.signature", encode(&json!({ "alg": "none" })), encode(claims))
}

async fn usercode(State(inner): State<Arc<Mutex<Inner>>>, Json(body): Json<Value>) -> Response {
    if body["client_id"] != CLIENT_ID {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid_client" }))).into_response();
    }
    let mut inner = inner.lock().expect("state");
    let device_auth_id = format!("{}-device-{}", inner.token_prefix, Uuid::new_v4().simple());
    let user_code = format!("CODE-{}", &Uuid::new_v4().simple().to_string()[..4]).to_uppercase();
    inner.devices.insert(
        device_auth_id.clone(),
        Device {
            user_code: user_code.clone(),
            decision: Decision::Pending,
        },
    );
    Json(json!({ "device_auth_id": device_auth_id, "user_code": user_code, "interval": inner.interval }))
        .into_response()
}

async fn device_token(State(inner): State<Arc<Mutex<Inner>>>, Json(body): Json<Value>) -> Response {
    let mut inner = inner.lock().expect("state");
    inner.polls += 1;
    if let Some((status, body)) = inner.next_poll_answer.take() {
        return (StatusCode::from_u16(status).expect("status"), Json(body)).into_response();
    }
    if std::mem::take(&mut inner.slow_down_next) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "slow_down" }))).into_response();
    }
    let id = body["device_auth_id"].as_str().unwrap_or_default().to_string();
    let Some(device) = inner.devices.get(&id) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": { "code": "invalid_request" } })),
        )
            .into_response();
    };
    if body["user_code"].as_str() != Some(device.user_code.as_str()) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": { "code": "invalid_request" } })),
        )
            .into_response();
    }
    match &device.decision {
        Decision::Pending => (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": { "code": "deviceauth_authorization_pending" } })),
        )
            .into_response(),
        Decision::Denied => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": { "code": "access_denied" } })),
        )
            .into_response(),
        Decision::Approved(account) => {
            let account = account.clone();
            inner.devices.remove(&id);
            let code = format!("{}-code-{}", inner.token_prefix, Uuid::new_v4().simple());
            let verifier = format!("{}-verifier-{}", inner.token_prefix, Uuid::new_v4().simple());
            inner.codes.insert(code.clone(), (verifier.clone(), account));
            Json(json!({ "authorization_code": code, "code_verifier": verifier })).into_response()
        }
    }
}

fn tokens_for(inner: &mut Inner, account: &Account) -> Value {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("time")
        .as_secs();
    let access = jwt(&json!({
        "https://api.openai.com/auth": { "chatgpt_account_id": account.id },
        "prefix": format!("{}-access-{}", inner.token_prefix, Uuid::new_v4().simple()),
        "exp": now + u64::try_from(inner.expires_in).expect("expires_in"),
    }));
    let id_token = jwt(&json!({ "email": account.email }));
    let refresh = format!("{}-refresh-{}", inner.token_prefix, Uuid::new_v4().simple());
    inner.refresh_tokens.insert(refresh.clone(), (account.clone(), false));
    let mut answer = json!({
        "access_token": access,
        "refresh_token": refresh,
        "id_token": id_token,
        "expires_in": inner.expires_in,
        "token_type": "Bearer",
    });
    if inner.omit_expires_in {
        answer.as_object_mut().expect("object").remove("expires_in");
    }
    answer
}

async fn oauth_token(State(inner): State<Arc<Mutex<Inner>>>, Form(form): Form<HashMap<String, String>>) -> Response {
    let invalid_grant = || (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid_grant" }))).into_response();
    if form.get("client_id").map(String::as_str) != Some(CLIENT_ID) {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "invalid_client" }))).into_response();
    }
    if form.get("grant_type").map(String::as_str) == Some("authorization_code") {
        inner.lock().expect("state").exchanges += 1;
    }
    if std::mem::take(&mut inner.lock().expect("state").token_down_next) {
        return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": "unavailable" }))).into_response();
    }
    let answer = inner.lock().expect("state").next_token_answer.take();
    if let Some((status, body)) = answer {
        return (StatusCode::from_u16(status).expect("status"), Json(body)).into_response();
    }
    if form.get("grant_type").map(String::as_str) == Some("authorization_code") {
        let held = inner.lock().expect("state").held_exchange.take();
        if let Some((arrived, release)) = held {
            let _ = arrived.send(());
            let _ = release.await;
        }
    }
    match form.get("grant_type").map(String::as_str) {
        Some("authorization_code") => {
            let mut inner = inner.lock().expect("state");
            let code = form.get("code").cloned().unwrap_or_default();
            let Some((verifier, account)) = inner.codes.remove(&code) else {
                return invalid_grant();
            };
            if form.get("code_verifier") != Some(&verifier) {
                return invalid_grant();
            }
            // The device flow's own return address, as the CLI sends it.
            if form.get("redirect_uri") != Some(&format!("{}/deviceauth/callback", inner.base_url)) {
                return invalid_grant();
            }
            let mut tokens = tokens_for(&mut inner, &account);
            if inner.omit_refresh_token {
                tokens.as_object_mut().expect("object").remove("refresh_token");
            }
            Json(tokens).into_response()
        }
        Some("refresh_token") => {
            let held = {
                let mut inner = inner.lock().expect("state");
                inner.refreshes += 1;
                inner.held_refresh.take()
            };
            if let Some((arrived, release)) = held {
                let _ = arrived.send(());
                let _ = release.await;
            }
            let mut inner = inner.lock().expect("state");
            let refresh = form.get("refresh_token").cloned().unwrap_or_default();
            let Some((account, revoked)) = inner.refresh_tokens.get(&refresh).cloned() else {
                return invalid_grant();
            };
            if revoked {
                if inner.revoked_with_401 {
                    return (
                        StatusCode::UNAUTHORIZED,
                        Json(json!({ "error": { "code": "refresh_token_invalidated", "message": "revoked" } })),
                    )
                        .into_response();
                }
                return invalid_grant();
            }
            // The provider rotates the refresh token: the used one stops working.
            inner.refresh_tokens.remove(&refresh);
            Json(tokens_for(&mut inner, &account)).into_response()
        }
        _ => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "unsupported_grant_type" })),
        )
            .into_response(),
    }
}
