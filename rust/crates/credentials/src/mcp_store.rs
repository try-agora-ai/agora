//! The only code that reads or writes the tables of the authorization at remote MCP servers (#621): the OAuth client
//! per issuer and the authorization started. Every query takes the workspace and filters by it. The client secret and
//! the PKCE verifier arrive here already sealed.

use sqlx::{PgExecutor, PgPool};
use uuid::Uuid;

use crate::contract::TokenEndpointAuthMethod;
use crate::ids::{ConnectionId, WorkspaceId};
use crate::store::StoreError;

/// Where a client belongs: one per workspace, issuer and return address.
pub struct ClientKey<'a> {
    pub workspace: WorkspaceId,
    pub issuer: &'a str,
    pub redirect_uri: &'a str,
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
        "SELECT pg_advisory_xact_lock(hashtextextended('oauth_client:' || $1::text || '|' || $2 || '|' || $3, 0))",
    )
    .bind(key.workspace.uuid())
    .bind(key.issuer)
    .bind(key.redirect_uri)
    .execute(executor)
    .await?;
    Ok(())
}

pub async fn find_client(executor: impl PgExecutor<'_>, key: &ClientKey<'_>) -> Result<Option<ClientRow>, StoreError> {
    sqlx::query_as(
        "SELECT id, client_id FROM oauth_client WHERE workspace_id = $1 AND issuer = $2 AND redirect_uri = $3",
    )
    .bind(key.workspace.uuid())
    .bind(key.issuer)
    .bind(key.redirect_uri)
    .fetch_optional(executor)
    .await
}

/// Inserts the client, or puts it in the row of its key, which keeps its id: a secret is sealed for the row it goes to.
pub async fn save_client(
    executor: impl PgExecutor<'_>,
    key: &ClientKey<'_>,
    client: NewClient<'_>,
) -> Result<(), StoreError> {
    let (secret, key_version) = client.client_secret.unzip();
    sqlx::query(
        "INSERT INTO oauth_client (id, workspace_id, issuer, redirect_uri, registration, client_id,
           encrypted_client_secret, key_version, token_endpoint_auth_method, authorization_endpoint, token_endpoint)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (workspace_id, issuer, redirect_uri) DO UPDATE SET registration = EXCLUDED.registration,
           client_id = EXCLUDED.client_id, encrypted_client_secret = EXCLUDED.encrypted_client_secret,
           key_version = EXCLUDED.key_version, token_endpoint_auth_method = EXCLUDED.token_endpoint_auth_method,
           authorization_endpoint = EXCLUDED.authorization_endpoint, token_endpoint = EXCLUDED.token_endpoint,
           updated_at = now()
         WHERE oauth_client.id = EXCLUDED.id",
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
}

/// An authorization lasts as long as an Owner takes at the server's screen. `false` when the workspace already has one
/// with this state, which is not replaced.
pub async fn insert_authorization(pool: &PgPool, new: NewAuthorization<'_>) -> Result<bool, StoreError> {
    let inserted = sqlx::query(
        "INSERT INTO oauth_authorization (id, workspace_id, connection_id, oauth_client_id, state_sha256,
           encrypted_code_verifier, key_version, resource, scope, redirect_uri, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now() + interval '15 minutes')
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
    .execute(pool)
    .await?;
    Ok(inserted.rows_affected() == 1)
}
