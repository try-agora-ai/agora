//! The only code that reads or writes the tables of the authorization at remote MCP servers (#621, #628): the OAuth
//! client per issuer and the authorization started. Every query takes the workspace and filters by it. The client secret and
//! the PKCE verifier arrive here already sealed.

use sqlx::{PgExecutor, PgPool};
use uuid::Uuid;

use crate::contract::TokenEndpointAuthMethod;
use crate::ids::{ConnectionId, WorkspaceId};
use crate::store::StoreError;

/// Where a client belongs: one per workspace, issuer, return address and MCP server (#628), so a server that names
/// another's issuer does not get its client.
pub struct ClientKey<'a> {
    pub workspace: WorkspaceId,
    pub issuer: &'a str,
    pub redirect_uri: &'a str,
    pub resource: &'a str,
}

pub struct NewClient<'a> {
    pub id: Uuid,
    pub catalog: bool,
    pub client_id: &'a str,
    pub client_secret: Option<(Vec<u8>, i16)>,
    pub auth_method: TokenEndpointAuthMethod,
    pub authorization_endpoint: &'a str,
    pub token_endpoint: &'a str,
}

#[derive(sqlx::FromRow)]
pub struct ClientRow {
    pub id: Uuid,
    pub client_id: String,
    pub registration: String,
}

fn auth_method_column(method: TokenEndpointAuthMethod) -> &'static str {
    match method {
        TokenEndpointAuthMethod::None => "none",
        TokenEndpointAuthMethod::ClientSecretBasic => "client_secret_basic",
        TokenEndpointAuthMethod::ClientSecretPost => "client_secret_post",
    }
}

/// Holds the lock of a client's key until the transaction ends: two authorizations at the same issuer keep one client.
pub async fn lock_client(executor: impl PgExecutor<'_>, key: &ClientKey<'_>) -> Result<(), StoreError> {
    sqlx::query(
        "SELECT pg_advisory_xact_lock(
           hashtextextended('oauth_client:' || $1::text || '|' || $2 || '|' || $3 || '|' || $4, 0))",
    )
    .bind(key.workspace.uuid())
    .bind(key.issuer)
    .bind(key.redirect_uri)
    .bind(key.resource)
    .execute(executor)
    .await?;
    Ok(())
}

pub async fn find_client(executor: impl PgExecutor<'_>, key: &ClientKey<'_>) -> Result<Option<ClientRow>, StoreError> {
    sqlx::query_as(
        "SELECT id, client_id, registration FROM oauth_client
         WHERE workspace_id = $1 AND issuer = $2 AND redirect_uri = $3 AND resource = $4 AND replaced_at IS NULL",
    )
    .bind(key.workspace.uuid())
    .bind(key.issuer)
    .bind(key.redirect_uri)
    .bind(key.resource)
    .fetch_optional(executor)
    .await
}

/// #628: the client in use of its key stops being so; the authorizations started with it keep it.
pub async fn replace_client(executor: impl PgExecutor<'_>, workspace: WorkspaceId, id: Uuid) -> Result<(), StoreError> {
    sqlx::query("UPDATE oauth_client SET replaced_at = now(), updated_at = now() WHERE workspace_id = $1 AND id = $2")
        .bind(workspace.uuid())
        .bind(id)
        .execute(executor)
        .await?;
    Ok(())
}

/// A client is a new row, never rewritten (#628): a secret is sealed for the row it goes to.
pub async fn save_client(
    executor: impl PgExecutor<'_>,
    key: &ClientKey<'_>,
    client: NewClient<'_>,
) -> Result<(), StoreError> {
    let (secret, key_version) = client.client_secret.unzip();
    sqlx::query(
        "INSERT INTO oauth_client (id, workspace_id, issuer, redirect_uri, registration, client_id,
           encrypted_client_secret, key_version, token_endpoint_auth_method, authorization_endpoint, token_endpoint,
           resource)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
    )
    .bind(client.id)
    .bind(key.workspace.uuid())
    .bind(key.issuer)
    .bind(key.redirect_uri)
    .bind(if client.catalog { "catalog" } else { "dynamic" })
    .bind(client.client_id)
    .bind(secret)
    .bind(key_version)
    .bind(auth_method_column(client.auth_method))
    .bind(client.authorization_endpoint)
    .bind(client.token_endpoint)
    .bind(key.resource)
    .execute(executor)
    .await?;
    Ok(())
}

pub struct NewAuthorization<'a> {
    pub workspace: WorkspaceId,
    pub connection: ConnectionId,
    pub client: Uuid,
    pub state_sha256: &'a [u8],
    pub code_verifier: Vec<u8>,
    pub key_version: i16,
    pub resource: &'a str,
    pub scope: Option<&'a str>,
    pub redirect_uri: &'a str,
    pub token_endpoint: &'a str,
    /// #673: the member a personal authorization is for; `None` for the workspace's connection.
    pub person: Option<Uuid>,
}

/// An authorization lasts as long as an Owner takes at the server's screen. `false` when the workspace already has one
/// with this state, which is not replaced.
pub async fn insert_authorization(pool: &PgPool, new: NewAuthorization<'_>) -> Result<bool, StoreError> {
    let inserted = sqlx::query(
        "INSERT INTO oauth_authorization (id, workspace_id, connection_id, oauth_client_id, state_sha256,
           encrypted_code_verifier, key_version, resource, scope, redirect_uri, token_endpoint, expires_at, user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now() + interval '15 minutes', $12)
         ON CONFLICT (workspace_id, state_sha256) DO NOTHING",
    )
    .bind(Uuid::now_v7())
    .bind(new.workspace.uuid())
    .bind(new.connection.uuid())
    .bind(new.client)
    .bind(new.state_sha256)
    .bind(new.code_verifier)
    .bind(new.key_version)
    .bind(new.resource)
    .bind(new.scope)
    .bind(new.redirect_uri)
    .bind(new.token_endpoint)
    .bind(new.person)
    .execute(pool)
    .await?;
    Ok(inserted.rows_affected() == 1)
}

/// #628: the authorizations of the workspace whose Owner did not come back in time.
pub async fn delete_expired_authorizations(pool: &PgPool, workspace: WorkspaceId) -> Result<(), StoreError> {
    sqlx::query("DELETE FROM oauth_authorization WHERE workspace_id = $1 AND expires_at < now()")
        .bind(workspace.uuid())
        .execute(pool)
        .await?;
    Ok(())
}

/// An authorization started, as its exchange needs it.
#[derive(sqlx::FromRow)]
pub struct PendingAuthorization {
    pub connection_id: Uuid,
    pub oauth_client_id: Uuid,
    pub encrypted_code_verifier: Vec<u8>,
    pub key_version: i16,
    pub resource: String,
    pub redirect_uri: String,
    pub token_endpoint: String,
    pub fresh: bool,
    pub user_id: Option<Uuid>,
    pub scope: Option<String>,
}

/// Takes the authorization of a state out, so its code is exchanged once: deleted whether it is used or refused.
pub async fn take_authorization(
    pool: &PgPool,
    workspace: WorkspaceId,
    state_sha256: &[u8],
) -> Result<Option<PendingAuthorization>, StoreError> {
    sqlx::query_as(
        "DELETE FROM oauth_authorization WHERE workspace_id = $1 AND state_sha256 = $2
         RETURNING connection_id, oauth_client_id, encrypted_code_verifier, key_version, resource, redirect_uri,
           token_endpoint, expires_at > now() AS fresh, user_id, scope",
    )
    .bind(workspace.uuid())
    .bind(state_sha256)
    .fetch_optional(pool)
    .await
}

/// A client as a call to the token endpoint needs it; the secret still sealed.
#[derive(sqlx::FromRow)]
pub struct StoredClient {
    pub client_id: String,
    pub encrypted_client_secret: Option<Vec<u8>>,
    pub key_version: Option<i16>,
    pub token_endpoint_auth_method: String,
}

/// The client of an authorization or a credential, replaced or not.
pub async fn find_client_by_id(
    executor: impl PgExecutor<'_>,
    workspace: WorkspaceId,
    id: Uuid,
) -> Result<Option<StoredClient>, StoreError> {
    sqlx::query_as(
        "SELECT client_id, encrypted_client_secret, key_version, token_endpoint_auth_method
         FROM oauth_client WHERE workspace_id = $1 AND id = $2",
    )
    .bind(workspace.uuid())
    .bind(id)
    .fetch_optional(executor)
    .await
}

/// #673: where a client authorizes, and the return address it was registered with, replaced or not.
#[derive(sqlx::FromRow)]
pub struct ClientEndpoints {
    pub client_id: String,
    pub authorization_endpoint: String,
    pub redirect_uri: String,
}

pub async fn find_client_endpoints(
    executor: impl PgExecutor<'_>,
    workspace: WorkspaceId,
    id: Uuid,
) -> Result<Option<ClientEndpoints>, StoreError> {
    sqlx::query_as(
        "SELECT client_id, authorization_endpoint, redirect_uri FROM oauth_client WHERE workspace_id = $1 AND id = $2",
    )
    .bind(workspace.uuid())
    .bind(id)
    .fetch_optional(executor)
    .await
}
