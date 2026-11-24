//! The internal HTTP API. A handler validates the body, calls one use case and maps the result; errors are RFC 9457
//! problems with a code from the closed list (ADR-0011). Every route but `/health` needs a caller's token.

use std::sync::Arc;
use std::time::Instant;

use axum::body::Bytes;
use axum::extract::rejection::QueryRejection;
use axum::extract::{DefaultBodyLimit, MatchedPath, Query, Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Serialize;
use serde::de::DeserializeOwned;
use tracing::{Instrument, field};
use tracing_opentelemetry::OpenTelemetrySpanExt;

use crate::config::Caller;
use crate::contract::{
    CreateDataSourceRequest, ErrorCode, ExtractQuery, FindNodesRequest, HealthResponse, ListDataSourcesRequest,
    ListNodesRequest, Problem, RemoveDataSourceRequest, RemoveDocumentRequest, SearchRequest, SearchResponse,
    StorageUsageRequest, UpsertDocumentRequest,
};
use crate::extract::ExtractError;
use crate::filter::{FilterError, SearchFilter};
use crate::service::{Core, CoreError};
use crate::telemetry::caller_context;

/// Connectors send the whole extracted text and the Core cuts it at the limit per document, so a body may be far
/// larger than what is kept. A file sent to the extraction is at most the API's 50 MB.
const MAX_BODY_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone)]
struct AppState {
    core: Arc<Core>,
    callers: Arc<Vec<Caller>>,
}

pub fn router(core: Arc<Core>, callers: Vec<Caller>) -> Router {
    let state = AppState {
        core,
        callers: Arc::new(callers),
    };
    let api = Router::new()
        .route("/v1/data-sources", post(create_data_source))
        .route("/v1/data-sources/list", post(list_data_sources))
        .route("/v1/data-sources/remove", post(remove_data_source))
        .route("/v1/documents", post(upsert_document))
        .route("/v1/documents/remove", post(remove_document))
        .route("/v1/extract", post(extract))
        .route("/v1/nodes", post(list_nodes))
        .route("/v1/nodes/find", post(find_nodes))
        .route("/v1/search", post(search))
        .route("/v1/storage", post(storage_usage))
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
}

impl ApiError {
    fn new(status: StatusCode, code: ErrorCode, title: &'static str, detail: Option<String>) -> Self {
        Self {
            status,
            code,
            title,
            detail,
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
        };
        let mut response = (self.status, Json(problem)).into_response();
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/problem+json"),
        );
        response
    }
}

impl From<CoreError> for ApiError {
    fn from(error: CoreError) -> Self {
        match error {
            CoreError::InvalidRequest(detail) => Self::invalid(detail),
            CoreError::DataSourceNotFound => Self::new(
                StatusCode::NOT_FOUND,
                ErrorCode::DataSourceNotFound,
                "Data source not found",
                None,
            ),
            // A file without text, or broken, is the file's answer, not the Core's failure (#249).
            CoreError::Extract(ExtractError::NoText) => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                ErrorCode::NoExtractableText,
                "No extractable text",
                None,
            ),
            CoreError::Extract(ExtractError::Unreadable) => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                ErrorCode::FileUnreadable,
                "File unreadable",
                None,
            ),
            CoreError::Store(_) | CoreError::OutsideWorkspace | CoreError::Embed(_) => {
                // The error's text never carries document text, queries or SQL values (see `CoreError`'s Display).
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

/// The body as `T`; the detail of a malformed body goes back to the caller and never to the logs.
fn parse<T: DeserializeOwned>(body: &Bytes) -> Result<T, ApiError> {
    serde_json::from_slice(body).map_err(|error| ApiError::invalid(error.to_string()))
}

fn ok<T: Serialize>(status: StatusCode, body: T) -> Response {
    (status, Json(body)).into_response()
}

async fn health(State(state): State<AppState>) -> Result<Response, ApiError> {
    state.core.health().await?;
    Ok(ok(
        StatusCode::OK,
        HealthResponse {
            status: "ok".to_string(),
        },
    ))
}

async fn create_data_source(State(state): State<AppState>, body: Bytes) -> Result<Response, ApiError> {
    let response = state
        .core
        .create_data_source(parse::<CreateDataSourceRequest>(&body)?)
        .await?;
    let status = if response.created {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok(ok(status, response))
}

async fn list_data_sources(State(state): State<AppState>, body: Bytes) -> Result<Response, ApiError> {
    let response = state
        .core
        .list_data_sources(parse::<ListDataSourcesRequest>(&body)?)
        .await?;
    Ok(ok(StatusCode::OK, response))
}

async fn remove_data_source(State(state): State<AppState>, body: Bytes) -> Result<Response, ApiError> {
    let response = state
        .core
        .remove_data_source(parse::<RemoveDataSourceRequest>(&body)?)
        .await?;
    Ok(ok(StatusCode::OK, response))
}

async fn upsert_document(State(state): State<AppState>, body: Bytes) -> Result<Response, ApiError> {
    let response = state
        .core
        .upsert_document(parse::<UpsertDocumentRequest>(&body)?)
        .await?;
    Ok(ok(StatusCode::OK, response))
}

async fn remove_document(State(state): State<AppState>, body: Bytes) -> Result<Response, ApiError> {
    let response = state
        .core
        .remove_document(parse::<RemoveDocumentRequest>(&body)?)
        .await?;
    Ok(ok(StatusCode::OK, response))
}

/// #1319: a reading, as a POST with the workspace in the body like the list of data sources.
async fn storage_usage(State(state): State<AppState>, body: Bytes) -> Result<Response, ApiError> {
    let response = state.core.storage_usage(parse::<StorageUsageRequest>(&body)?).await?;
    Ok(ok(StatusCode::OK, response))
}

/// The body is the file as it was sent, and the query its type: a JSON body would grow the file by a third.
async fn extract(
    State(state): State<AppState>,
    query: Result<Query<ExtractQuery>, QueryRejection>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let Query(query) = query.map_err(|error| ApiError::invalid(error.body_text()))?;
    let response = state.core.extract(query.kind, body).await?;
    Ok(ok(StatusCode::OK, response))
}

async fn list_nodes(State(state): State<AppState>, body: Bytes) -> Result<Response, ApiError> {
    let response = state.core.list_nodes(parse::<ListNodesRequest>(&body)?).await?;
    Ok(ok(StatusCode::OK, response))
}

async fn find_nodes(State(state): State<AppState>, body: Bytes) -> Result<Response, ApiError> {
    let response = state.core.find_nodes(parse::<FindNodesRequest>(&body)?).await?;
    Ok(ok(StatusCode::OK, response))
}

/// The filter is checked before anything else, each failure with its own code: a search never runs without it.
async fn search(State(state): State<AppState>, body: Bytes) -> Result<Response, ApiError> {
    let json: serde_json::Value = parse(&body)?;
    if json.get("filter").is_none_or(serde_json::Value::is_null) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            ErrorCode::FilterMissing,
            "A search needs a filter",
            Some("filter is required: the workspace and the slices the search may return".to_string()),
        ));
    }
    let request: SearchRequest = serde_json::from_value(json).map_err(|error| ApiError::invalid(error.to_string()))?;
    let filter = SearchFilter::new(
        request.filter.workspace_id,
        request.filter.slices.clone(),
        request.filter.updated_after_ms,
    )
    .map_err(|FilterError::Empty| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            ErrorCode::FilterEmpty,
            "The filter allows nothing",
            Some("filter.slices needs at least one slice, and descends_from at least one node".to_string()),
        )
    })?;
    let chunks = state.core.search(&request, filter).await?;
    Ok(ok(StatusCode::OK, SearchResponse { chunks }))
}

async fn not_found() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, ErrorCode::NotFound, "Not found", None)
}

/// Compares in time independent of where the first difference is, so a token cannot be guessed byte by byte.
fn same_secret(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

async fn authenticate(State(state): State<AppState>, request: Request, next: Next) -> Response {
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
            tracing::Span::current().record("caller", caller.name.as_str());
            next.run(request).await
        }
        None => ApiError::new(StatusCode::UNAUTHORIZED, ErrorCode::Unauthorized, "Unauthorized", None).into_response(),
    }
}

/// The span of each request: method, route pattern (never the path's values), status and the calling service; a child
/// of the caller's span when the caller sends its trace (#332).
async fn trace_request(request: Request, next: Next) -> Response {
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map_or_else(|| "unmatched".to_string(), |path| path.as_str().to_string());
    let method = request.method().to_string();
    let span = tracing::info_span!(
        "core.request",
        otel.name = format!("{method} {route}"),
        otel.kind = "server",
        http.request.method = %method,
        http.route = %route,
        http.response.status_code = field::Empty,
        caller = field::Empty,
    );
    // Before anything opens inside it: a span takes its trace from its parent's when it opens. A refused parent leaves
    // the request in a trace of its own.
    let _ = span.set_parent(caller_context(request.headers()));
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
