//! The internal HTTP API. A handler authorizes the calling service (`policy`), validates the body, calls one use
//! case and maps the result; errors are RFC 9457 problems with a code from the closed list (ADR-0011). Every route
//! but `/health` needs a caller's token.

use std::future::Future;
use std::sync::Arc;
use std::time::Instant;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, MatchedPath, Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use opentelemetry::KeyValue;
use opentelemetry::metrics::{Counter, Histogram};
use serde::Serialize;
use serde::de::DeserializeOwned;
use tracing::{Instrument, field};

use crate::config::Caller;
use crate::contract::{ConnectedAccount, ErrorCode, HealthResponse, Problem};
use crate::policy::{self, Operation, Service};
use crate::service::{Vault, VaultError};

/// A credential is a few tokens and names; anything much larger is not one.
const MAX_BODY_BYTES: usize = 64 * 1024;

#[derive(Clone)]
struct AppState {
    vault: Arc<Vault>,
    callers: Arc<Vec<Caller>>,
    metrics: Metrics,
}

/// Counts and durations by operation and outcome, never with an id or a value.
#[derive(Clone)]
struct Metrics {
    operations: Counter<u64>,
    duration: Histogram<f64>,
}

impl Metrics {
    fn new() -> Self {
        let meter = opentelemetry::global::meter("agora-credentials");
        Self {
            operations: meter
                .u64_counter("credentials.operations")
                .with_description("Operations on credentials, by operation and outcome")
                .build(),
            duration: meter
                .f64_histogram("credentials.operation.duration")
                .with_unit("ms")
                .with_description("Duration of an operation on credentials, from the request to the answer")
                .build(),
        }
    }
}

pub fn router(vault: Arc<Vault>, callers: Vec<Caller>) -> Router {
    let state = AppState {
        vault,
        callers: Arc::new(callers),
        metrics: Metrics::new(),
    };
    let api = Router::new()
        .route("/v1/credentials", post(store))
        .route("/v1/credentials/metadata", post(metadata))
        .route("/v1/credentials/access-token", post(access_token))
        .route("/v1/credentials/replace", post(replace_tokens))
        .route("/v1/credentials/retire", post(retire))
        .route("/v1/credentials/invalidate", post(invalidate))
        .route("/v1/oauth/authorization-url", post(authorization_url))
        .route("/v1/oauth/connect", post(connect))
        .route("/v1/oauth/reconnect", post(reconnect))
        .route("/v1/mcp/authorization-url", post(mcp_authorization_url))
        .route("/v1/mcp/connect", post(mcp_connect))
        .route("/v1/subscriptions/device-authorization", post(device_authorization))
        .route(
            "/v1/subscriptions/device-authorization/poll",
            post(device_authorization_poll),
        )
        .route(
            "/v1/mcp/personal-authorization-url",
            post(mcp_personal_authorization_url),
        )
        // At the edge of the sub-router, so a new route cannot be left public by mistake.
        .route_layer(middleware::from_fn_with_state(state.clone(), authenticate));
    Router::new()
        .route("/health", get(health))
        .merge(api)
        // A route layer, so the route pattern is known; it wraps the authentication, which records the caller in it.
        .route_layer(middleware::from_fn(trace_request))
        .fallback(not_found)
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .with_state(state)
}

struct ApiError {
    status: StatusCode,
    code: ErrorCode,
    title: &'static str,
    detail: Option<String>,
    // Boxed, so the error stays small enough to return by value (clippy::result_large_err).
    account: Option<Box<ConnectedAccount>>,
    grant: Option<i64>,
}

impl ApiError {
    fn new(status: StatusCode, code: ErrorCode, title: &'static str, detail: Option<String>) -> Self {
        Self {
            status,
            code,
            title,
            detail,
            account: None,
            grant: None,
        }
    }

    fn invalid(detail: String) -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            ErrorCode::InvalidRequest,
            "Invalid request",
            Some(detail),
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let problem = Problem {
            kind: "about:blank".to_string(),
            title: self.title.to_string(),
            status: self.status.as_u16(),
            code: self.code,
            detail: self.detail,
            account: self.account.map(|account| *account),
            grant: self.grant,
        };
        let mut response = (self.status, Json(problem)).into_response();
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/problem+json"),
        );
        response
    }
}

impl From<VaultError> for ApiError {
    fn from(error: VaultError) -> Self {
        match error {
            VaultError::InvalidRequest(detail) => Self::invalid(detail),
            // Also for a credential of another workspace: the answer does not reveal that it exists.
            VaultError::NotFound => Self::new(
                StatusCode::NOT_FOUND,
                ErrorCode::CredentialNotFound,
                "Credential not found",
                None,
            ),
            VaultError::Exists => Self::new(
                StatusCode::CONFLICT,
                ErrorCode::CredentialExists,
                "The Connection already has a credential",
                Some("replace its tokens, or retire it first".to_string()),
            ),
            VaultError::Invalid => Self::new(
                StatusCode::CONFLICT,
                ErrorCode::CredentialInvalid,
                "The credential needs reconnecting",
                None,
            ),
            // #382: as the operation refused by `operate`, and before reading the token.
            VaultError::Forbidden => Self::new(
                StatusCode::FORBIDDEN,
                ErrorCode::Forbidden,
                "This service may not do that",
                Some("this service may not read the tokens of this provider".to_string()),
            ),
            VaultError::ProviderNotConfigured => Self::new(
                StatusCode::NOT_IMPLEMENTED,
                ErrorCode::ProviderNotConfigured,
                "The vault has no client for this provider",
                None,
            ),
            VaultError::CodeRefused => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                ErrorCode::CodeRefused,
                "The provider refused the code",
                None,
            ),
            // #298: the account refused is named, for the Owner to see which one it was; the tokens are dropped.
            VaultError::AccountMismatch(account) => Self {
                account: Some(Box::new(account)),
                ..Self::new(
                    StatusCode::CONFLICT,
                    ErrorCode::AccountMismatch,
                    "The provider authorized another account",
                    Some("reconnect with the account the credential was connected with".to_string()),
                )
            },
            // #382: the grant held now, so the caller that holds the Tool's lock can name it and write over the late one.
            VaultError::Superseded(grant) => Self {
                grant: Some(grant),
                ..Self::new(
                    StatusCode::CONFLICT,
                    ErrorCode::CredentialSuperseded,
                    "A newer replacement came first",
                    None,
                )
            },
            VaultError::AddressRefused => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                ErrorCode::ServerAddressRefused,
                "The server's address is refused",
                Some("the server and the addresses its metadata names are public https addresses".to_string()),
            ),
            VaultError::AuthorizationNotFound => Self::new(
                StatusCode::NOT_FOUND,
                ErrorCode::AuthorizationNotFound,
                "Authorization not found",
                Some("start the authorization again".to_string()),
            ),
            VaultError::RegistrationUnavailable => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                ErrorCode::RegistrationUnavailable,
                "The authorization server registers no client",
                Some("give the client the server's OAuth application has".to_string()),
            ),
            VaultError::ProviderUnavailable(reason) => {
                // The reason is one of ours, never the provider's answer, which can quote the code.
                tracing::warn!(reason, "provider unavailable");
                Self::new(
                    StatusCode::BAD_GATEWAY,
                    ErrorCode::ProviderUnavailable,
                    "The provider did not answer",
                    None,
                )
            }
            VaultError::Store(_) | VaultError::Seal(_) | VaultError::Open(..) => {
                // The error's text never carries a token, a key or a SQL value (see `VaultError`'s Display).
                tracing::error!(error = %error, "request failed");
                Self::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    ErrorCode::Internal,
                    "Internal error",
                    None,
                )
            }
        }
    }
}

/// The body as `T`. serde quotes a bad value in its message, so the detail goes back to the caller and never to
/// the logs.
fn parse<T: DeserializeOwned>(body: &Bytes) -> Result<T, ApiError> {
    serde_json::from_slice(body).map_err(|error| ApiError::invalid(error.to_string()))
}

fn ok<T: Serialize>(status: StatusCode, body: T) -> Response {
    (status, Json(body)).into_response()
}

/// Refuses an operation the calling service may not do, before reading the body, and records the operation's
/// outcome and duration.
async fn operate<F>(state: &AppState, service: Service, operation: Operation, run: F) -> Response
where
    F: Future<Output = Result<Response, ApiError>>,
{
    let started = Instant::now();
    let result = if policy::can(service, operation) {
        run.await
    } else {
        Err(ApiError::new(
            StatusCode::FORBIDDEN,
            ErrorCode::Forbidden,
            "This service may not do that",
            Some(format!("{} may not {}", service.name(), operation.name())),
        ))
    };
    let outcome = match &result {
        Ok(_) => "ok",
        Err(error) => error.code.as_str(),
    };
    let attributes = [
        KeyValue::new("operation", operation.name()),
        KeyValue::new("outcome", outcome),
    ];
    state.metrics.operations.add(1, &attributes);
    state
        .metrics
        .duration
        .record(started.elapsed().as_secs_f64() * 1000.0, &attributes);
    result.unwrap_or_else(IntoResponse::into_response)
}

async fn health(State(state): State<AppState>) -> Result<Response, ApiError> {
    state.vault.health().await?;
    Ok(ok(
        StatusCode::OK,
        HealthResponse {
            status: "ok".to_string(),
        },
    ))
}

async fn store(State(state): State<AppState>, Extension(service): Extension<Service>, body: Bytes) -> Response {
    operate(&state, service, Operation::Store, async {
        let response = state.vault.store(parse(&body)?).await?;
        Ok(ok(StatusCode::CREATED, response))
    })
    .await
}

async fn metadata(State(state): State<AppState>, Extension(service): Extension<Service>, body: Bytes) -> Response {
    operate(&state, service, Operation::ReadMetadata, async {
        Ok(ok(StatusCode::OK, state.vault.metadata(parse(&body)?).await?))
    })
    .await
}

async fn access_token(State(state): State<AppState>, Extension(service): Extension<Service>, body: Bytes) -> Response {
    operate(&state, service, Operation::ReadAccessToken, async {
        let may_read = |provider| policy::may_read_token_of(service, provider);
        Ok(ok(
            StatusCode::OK,
            state.vault.access_token(parse(&body)?, may_read).await?,
        ))
    })
    .await
}

async fn replace_tokens(
    State(state): State<AppState>,
    Extension(service): Extension<Service>,
    body: Bytes,
) -> Response {
    operate(&state, service, Operation::ReplaceTokens, async {
        Ok(ok(StatusCode::OK, state.vault.replace_tokens(parse(&body)?).await?))
    })
    .await
}

async fn retire(State(state): State<AppState>, Extension(service): Extension<Service>, body: Bytes) -> Response {
    operate(&state, service, Operation::Retire, async {
        Ok(ok(StatusCode::OK, state.vault.retire(parse(&body)?).await?))
    })
    .await
}

async fn authorization_url(
    State(state): State<AppState>,
    Extension(service): Extension<Service>,
    body: Bytes,
) -> Response {
    operate(&state, service, Operation::AuthorizationUrl, async {
        Ok(ok(StatusCode::OK, state.vault.authorization_url(parse(&body)?)?))
    })
    .await
}

async fn connect(State(state): State<AppState>, Extension(service): Extension<Service>, body: Bytes) -> Response {
    operate(&state, service, Operation::Connect, async {
        Ok(ok(StatusCode::CREATED, state.vault.connect(parse(&body)?).await?))
    })
    .await
}

async fn reconnect(State(state): State<AppState>, Extension(service): Extension<Service>, body: Bytes) -> Response {
    operate(&state, service, Operation::Reconnect, async {
        Ok(ok(StatusCode::OK, state.vault.reconnect(parse(&body)?).await?))
    })
    .await
}

async fn mcp_authorization_url(
    State(state): State<AppState>,
    Extension(service): Extension<Service>,
    body: Bytes,
) -> Response {
    operate(&state, service, Operation::McpAuthorizationUrl, async {
        Ok(ok(
            StatusCode::OK,
            state.vault.mcp_authorization_url(parse(&body)?).await?,
        ))
    })
    .await
}

async fn mcp_personal_authorization_url(
    State(state): State<AppState>,
    Extension(service): Extension<Service>,
    body: Bytes,
) -> Response {
    operate(&state, service, Operation::McpPersonalAuthorizationUrl, async {
        Ok(ok(
            StatusCode::OK,
            state.vault.mcp_personal_authorization_url(parse(&body)?).await?,
        ))
    })
    .await
}

async fn mcp_connect(State(state): State<AppState>, Extension(service): Extension<Service>, body: Bytes) -> Response {
    operate(&state, service, Operation::McpConnect, async {
        Ok(ok(StatusCode::CREATED, state.vault.mcp_connect(parse(&body)?).await?))
    })
    .await
}

async fn invalidate(State(state): State<AppState>, Extension(service): Extension<Service>, body: Bytes) -> Response {
    operate(&state, service, Operation::Invalidate, async {
        Ok(ok(StatusCode::OK, state.vault.invalidate(parse(&body)?).await?))
    })
    .await
}

async fn device_authorization(
    State(state): State<AppState>,
    Extension(service): Extension<Service>,
    body: Bytes,
) -> Response {
    operate(&state, service, Operation::DeviceAuthorization, async {
        Ok(ok(
            StatusCode::CREATED,
            state.vault.start_device_authorization(parse(&body)?).await?,
        ))
    })
    .await
}

async fn device_authorization_poll(
    State(state): State<AppState>,
    Extension(service): Extension<Service>,
    body: Bytes,
) -> Response {
    operate(&state, service, Operation::DeviceAuthorizationPoll, async {
        Ok(ok(
            StatusCode::OK,
            state.vault.poll_device_authorization(parse(&body)?).await?,
        ))
    })
    .await
}

async fn not_found() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, ErrorCode::NotFound, "Not found", None)
}

/// Compares in time independent of where the first difference is, so a token cannot be guessed byte by byte.
fn same_secret(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

/// Names the calling service for the handlers, by its token.
async fn authenticate(State(state): State<AppState>, mut request: Request, next: Next) -> Response {
    let token = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "));
    let caller = token.and_then(|token| {
        state
            .callers
            .iter()
            .find(|caller| same_secret(caller.token.as_bytes(), token.as_bytes()))
    });
    match caller {
        Some(caller) => {
            tracing::Span::current().record("caller", caller.service.name());
            request.extensions_mut().insert(caller.service);
            next.run(request).await
        }
        None => ApiError::new(StatusCode::UNAUTHORIZED, ErrorCode::Unauthorized, "Unauthorized", None).into_response(),
    }
}

/// The span of each request: method, route pattern, status and the calling service. No route has a value in its
/// path, and no span records a body.
async fn trace_request(request: Request, next: Next) -> Response {
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map_or_else(|| "unmatched".to_string(), |path| path.as_str().to_string());
    let method = request.method().to_string();
    let span = tracing::info_span!(
        "credentials.request",
        otel.name = format!("{method} {route}"),
        otel.kind = "server",
        http.request.method = %method,
        http.route = %route,
        http.response.status_code = field::Empty,
        caller = field::Empty,
    );
    let started = Instant::now();
    let response = next.run(request).instrument(span.clone()).await;
    let status = response.status().as_u16();
    span.record("http.response.status_code", status);
    span.in_scope(|| {
        tracing::info!(
            http.route = %route,
            http.response.status_code = status,
            duration_ms = started.elapsed().as_millis() as u64,
            "request completed"
        );
    });
    response
}
