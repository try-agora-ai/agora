//! A fake OAuth provider on the network (#247), standing for Notion and Google at once: the authorization that
//! approves or denies, the exchange of the code, the renewal, revocation, and an account per code. It counts the
//! renewals it answered and can hold each one for a while, so two readers at the same time meet on the vault's lock.

#![allow(dead_code)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use agora_credentials::config::{OAuthClient, Providers};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Form, Json, Router};
use serde_json::{Value, json};
use tokio::sync::oneshot;
use uuid::Uuid;

pub const CLIENT_ID: &str = "fake-client-id";

/// The account that authorizes at the provider.
#[derive(Clone, Debug)]
pub struct Account {
    pub id: String,
    pub name: String,
    pub email: String,
}

#[derive(Default)]
struct Inner {
    client_secret: String,
    /// The account the next authorization approves as; `None` denies it.
    next_approval: Option<Account>,
    codes: HashMap<String, Account>,
    access_tokens: HashMap<String, Account>,
    /// Each refresh token, and whether the person revoked it.
    refresh_tokens: HashMap<String, (Account, bool)>,
    expires_in: i64,
    refresh_delay: Duration,
    refreshes: usize,
    /// A prefix for every token handed out, to look for it in the vault's output.
    token_prefix: String,
    /// Status of the next answer of the token endpoint, instead of answering it.
    fail_next_with: Option<u16>,
    /// The next renewal says it arrived on the first and waits on the second before it answers.
    held_refresh: Option<(oneshot::Sender<()>, oneshot::Receiver<()>)>,
}

/// A renewal held at the provider: the test knows when it arrived and decides when it answers.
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
pub struct FakeProvider {
    pub url: String,
    inner: Arc<Mutex<Inner>>,
    server: Arc<tokio::task::JoinHandle<()>>,
}

impl FakeProvider {
    pub async fn start(client_secret: &str) -> Self {
        let inner = Arc::new(Mutex::new(Inner {
            client_secret: client_secret.to_string(),
            expires_in: 3600,
            ..Inner::default()
        }));
        let app = Router::new()
            .route("/authorize", get(authorize))
            .route("/notion/token", post(notion_token))
            .route("/google/token", post(google_token))
            .route("/google/about", get(google_about))
            .with_state(inner.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("address"));
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Self {
            url,
            inner,
            server: Arc::new(server),
        }
    }

    /// The vault's clients for both providers, pointing here.
    pub fn providers(&self) -> Providers {
        let client = |token_path: &str, account_url: Option<String>| OAuthClient {
            client_id: CLIENT_ID.to_string(),
            client_secret: self.lock().client_secret.clone(),
            authorize_url: format!("{}/authorize", self.url),
            token_url: format!("{}{token_path}", self.url),
            account_url,
        };
        Providers {
            notion: Some(client("/notion/token", None)),
            google: Some(client("/google/token", Some(format!("{}/google/about", self.url)))),
            openai_codex: None,
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().expect("the fake provider's state")
    }

    /// The next authorization approves as `account`.
    pub fn approve_as(&self, account: Account) {
        self.lock().next_approval = Some(account);
    }

    /// The next authorization is refused by the person.
    pub fn deny_next(&self) {
        self.lock().next_approval = None;
    }

    /// A code for `account`, as if the person had approved at the provider.
    pub fn code_for(&self, account: Account) -> String {
        let code = format!("code-{}", Uuid::new_v4());
        self.lock().codes.insert(code.clone(), account);
        code
    }

    /// Access tokens handed out from now on last this long.
    pub fn set_expires_in(&self, seconds: i64) {
        self.lock().expires_in = seconds;
    }

    /// Each renewal waits this long before it answers.
    pub fn set_refresh_delay(&self, delay: Duration) {
        self.lock().refresh_delay = delay;
    }

    /// The next renewal waits, after it arrives and before it answers, until the test releases it.
    pub fn hold_next_refresh(&self) -> HeldRefresh {
        let (arrived_tx, arrived) = oneshot::channel();
        let (release, release_rx) = oneshot::channel();
        self.lock().held_refresh = Some((arrived_tx, release_rx));
        HeldRefresh { arrived, release }
    }

    pub fn set_token_prefix(&self, prefix: &str) {
        self.lock().token_prefix = prefix.to_string();
    }

    /// The next call to a token endpoint answers this status, with no body of OAuth.
    pub fn fail_next_with(&self, status: u16) {
        self.lock().fail_next_with = Some(status);
    }

    /// The person revokes the access at the provider: every refresh token of the account stops working.
    pub fn revoke(&self, account_id: &str) {
        for (account, revoked) in self.lock().refresh_tokens.values_mut() {
            if account.id == account_id {
                *revoked = true;
            }
        }
    }

    pub fn refreshes(&self) -> usize {
        self.lock().refreshes
    }

    /// Whether `token` is an access token this provider handed out and still takes.
    pub fn takes(&self, token: &str) -> bool {
        self.lock().access_tokens.contains_key(token)
    }
}

impl Drop for FakeProvider {
    fn drop(&mut self) {
        if Arc::strong_count(&self.server) == 1 {
            self.server.abort();
        }
    }
}

type Shared = Arc<Mutex<Inner>>;

fn oauth_error(status: StatusCode, error: &str) -> Response {
    (status, Json(json!({ "error": error }))).into_response()
}

/// The person at the provider's screen: back to `redirect_uri` with a code, or with `access_denied`.
async fn authorize(State(inner): State<Shared>, Query(query): Query<HashMap<String, String>>) -> Response {
    let (Some(redirect), Some(state)) = (query.get("redirect_uri"), query.get("state")) else {
        return oauth_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if query.get("client_id").map(String::as_str) != Some(CLIENT_ID) {
        return oauth_error(StatusCode::BAD_REQUEST, "invalid_client");
    }
    let approval = inner.lock().expect("state").next_approval.clone();
    let mut back = reqwest::Url::parse(redirect).expect("redirect_uri");
    match approval {
        Some(account) => {
            let code = format!("code-{}", Uuid::new_v4());
            inner.lock().expect("state").codes.insert(code.clone(), account);
            back.query_pairs_mut()
                .append_pair("code", &code)
                .append_pair("state", state);
        }
        None => {
            back.query_pairs_mut()
                .append_pair("error", "access_denied")
                .append_pair("state", state);
        }
    }
    Redirect::to(back.as_str()).into_response()
}

/// A grant of the token endpoint, the same for both providers once the client is checked.
async fn grant(inner: &Shared, params: &HashMap<String, String>) -> Result<(Account, String, String, i64), Response> {
    if let Some(status) = inner.lock().expect("state").fail_next_with.take() {
        return Err(StatusCode::from_u16(status).expect("status").into_response());
    }
    let refreshing = params.get("grant_type").map(String::as_str) == Some("refresh_token");
    let account = if refreshing {
        let (delay, held) = {
            let mut state = inner.lock().expect("state");
            (state.refresh_delay, state.held_refresh.take())
        };
        tokio::time::sleep(delay).await;
        if let Some((arrived, release)) = held {
            let _ = arrived.send(());
            let _ = release.await;
        }
        let mut state = inner.lock().expect("state");
        state.refreshes += 1;
        let token = params.get("refresh_token").cloned().unwrap_or_default();
        match state.refresh_tokens.get(&token) {
            Some((account, false)) => account.clone(),
            _ => return Err(oauth_error(StatusCode::BAD_REQUEST, "invalid_grant")),
        }
    } else {
        let code = params.get("code").cloned().unwrap_or_default();
        // A code is taken once.
        match inner.lock().expect("state").codes.remove(&code) {
            Some(account) => account,
            None => return Err(oauth_error(StatusCode::BAD_REQUEST, "invalid_grant")),
        }
    };
    let mut state = inner.lock().expect("state");
    let access = format!("{}access-{}", state.token_prefix, Uuid::new_v4());
    let refresh = format!("{}refresh-{}", state.token_prefix, Uuid::new_v4());
    state.access_tokens.insert(access.clone(), account.clone());
    state.refresh_tokens.insert(refresh.clone(), (account.clone(), false));
    Ok((account, access, refresh, state.expires_in))
}

fn basic_client(headers: &HeaderMap) -> Option<(String, String)> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let encoded = value.strip_prefix("Basic ")?;
    let decoded = base64_decode(encoded)?;
    let (id, secret) = decoded.split_once(':')?;
    Some((id.to_string(), secret.to_string()))
}

/// Base64 without a dependency: the fake only reads the Basic credentials.
fn base64_decode(text: &str) -> Option<String> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut bits = 0u32;
    let mut count = 0;
    let mut out = Vec::new();
    for byte in text.bytes().filter(|byte| *byte != b'=') {
        let value = ALPHABET.iter().position(|candidate| *candidate == byte)? as u32;
        bits = (bits << 6) | value;
        count += 6;
        if count >= 8 {
            count -= 8;
            out.push((bits >> count) as u8);
            bits &= (1 << count) - 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Notion: JSON, the client in Basic authentication, and the workspace that authorized in the answer.
async fn notion_token(
    State(inner): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<HashMap<String, Value>>,
) -> Response {
    let secret = inner.lock().expect("state").client_secret.clone();
    if basic_client(&headers) != Some((CLIENT_ID.to_string(), secret)) {
        return oauth_error(StatusCode::UNAUTHORIZED, "invalid_client");
    }
    let params: HashMap<String, String> = body
        .into_iter()
        .filter_map(|(key, value)| value.as_str().map(|value| (key, value.to_string())))
        .collect();
    match grant(&inner, &params).await {
        Ok((account, access, refresh, expires_in)) => Json(json!({
            "access_token": access,
            "token_type": "bearer",
            "refresh_token": refresh,
            "expires_in": expires_in,
            "bot_id": "bot-1",
            "workspace_id": account.id,
            "workspace_name": account.name,
            "owner": { "type": "user", "user": { "person": { "email": account.email } } },
        }))
        .into_response(),
        Err(response) => response,
    }
}

/// Google: a form with the client in it; the account is read from the Drive API afterwards.
async fn google_token(State(inner): State<Shared>, Form(params): Form<HashMap<String, String>>) -> Response {
    let secret = inner.lock().expect("state").client_secret.clone();
    if params.get("client_id").map(String::as_str) != Some(CLIENT_ID) || params.get("client_secret") != Some(&secret) {
        return oauth_error(StatusCode::UNAUTHORIZED, "invalid_client");
    }
    match grant(&inner, &params).await {
        Ok((_, access, refresh, expires_in)) => Json(json!({
            "access_token": access,
            "token_type": "Bearer",
            "refresh_token": refresh,
            "expires_in": expires_in,
            "scope": "https://www.googleapis.com/auth/drive.readonly",
        }))
        .into_response(),
        Err(response) => response,
    }
}

async fn google_about(State(inner): State<Shared>, headers: HeaderMap) -> Response {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or_default();
    match inner.lock().expect("state").access_tokens.get(token) {
        Some(account) => Json(json!({
            "user": {
                "kind": "drive#user",
                "permissionId": account.id,
                "displayName": account.name,
                "emailAddress": account.email,
            }
        }))
        .into_response(),
        None => oauth_error(StatusCode::UNAUTHORIZED, "invalid_token"),
    }
}
