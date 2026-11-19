// Derived from the Dust core: core/src/oauth/store.rs core/src/oauth/connection.rs, commit 97790b47b2b9f71777e04b97e5bc8e2aa5a32963.
// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to Cargo.toml.

//! The only code that reads or writes the vault's table. Every query takes the workspace and filters by it, and no
//! reading sees a retired credential (ADR-0024). Tokens arrive here already sealed.

use sqlx::{PgExecutor, PgPool};
use uuid::Uuid;

use crate::contract::{ConnectedAccount, CredentialStatus, Provider};
use crate::ids::{ConnectionId, CredentialId, UserId, WorkspaceId};

pub type StoreError = sqlx::Error;

/// The sealed tokens and what to store next to them.
pub struct SealedTokens {
    pub access_token: Vec<u8>,
    pub refresh_token: Option<Vec<u8>>,
    pub key_version: i16,
    pub access_token_expires_at_ms: Option<i64>,
}

pub struct NewCredential<'a> {
    pub workspace: WorkspaceId,
    pub connection: ConnectionId,
    pub provider: Provider,
    pub tokens: SealedTokens,
    pub account: &'a ConnectedAccount,
    pub oauth: Option<&'a McpGrant>,
    /// #673: the member whose own account it is; `None` for the workspace's connection.
    pub person: Option<UserId>,
    /// #673: the scope the authorization asked for, which a person's authorization asks for again.
    pub scope: Option<&'a str>,
}

/// #628 (ADR-0077): where an MCP server's tokens from OAuth are renewed: with this client, for this resource, at this
/// token endpoint.
#[derive(Clone, Debug)]
pub struct McpGrant {
    pub client: Uuid,
    pub resource: String,
    pub token_endpoint: String,
}

pub struct CredentialRow {
    pub id: CredentialId,
    pub connection: ConnectionId,
    pub provider: Provider,
    pub status: CredentialStatus,
    pub encrypted_access_token: Vec<u8>,
    pub encrypted_refresh_token: Option<Vec<u8>>,
    pub key_version: i16,
    pub access_token_expires_at_ms: Option<i64>,
    pub account: ConnectedAccount,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    /// The Owner's authorization the tokens came from (#255): the next one at each replacement, the same at a renewal.
    pub grant: i64,
    pub oauth: Option<McpGrant>,
    /// #673: the member whose own account it is; `None` for the workspace's connection.
    pub person: Option<UserId>,
    pub scope: Option<String>,
}

#[derive(sqlx::FromRow)]
struct CredentialRecord {
    id: Uuid,
    connection_id: Uuid,
    provider: String,
    status: String,
    encrypted_access_token: Option<Vec<u8>>,
    encrypted_refresh_token: Option<Vec<u8>>,
    key_version: i16,
    access_token_expires_at_ms: Option<i64>,
    account_id: String,
    account_name: Option<String>,
    account_email: Option<String>,
    created_at_ms: i64,
    updated_at_ms: i64,
    grant_number: i64,
    oauth_client_id: Option<Uuid>,
    resource: Option<String>,
    token_endpoint: Option<String>,
    user_id: Option<Uuid>,
    scope: Option<String>,
}

const COLUMNS: &str = "id, connection_id, provider, status, encrypted_access_token,
    encrypted_refresh_token, key_version,
    (extract(epoch FROM access_token_expires_at) * 1000)::bigint AS access_token_expires_at_ms,
    account_id, account_name, account_email,
    (extract(epoch FROM created_at) * 1000)::bigint AS created_at_ms,
    (extract(epoch FROM updated_at) * 1000)::bigint AS updated_at_ms,
    grant_number, oauth_client_id, resource, token_endpoint, user_id, scope";

impl CredentialRecord {
    fn into_row(self) -> Result<CredentialRow, StoreError> {
        Ok(CredentialRow {
            id: CredentialId::from_uuid(self.id),
            connection: ConnectionId::from_uuid(self.connection_id),
            provider: provider_from_column(&self.provider)?,
            status: status_from_column(&self.status)?,
            // Only a retired row has none, and no reading selects one.
            encrypted_access_token: self
                .encrypted_access_token
                .ok_or_else(|| sqlx::Error::Decode("a credential in use without its token".into()))?,
            encrypted_refresh_token: self.encrypted_refresh_token,
            key_version: self.key_version,
            access_token_expires_at_ms: self.access_token_expires_at_ms,
            account: ConnectedAccount {
                id: self.account_id,
                name: self.account_name,
                email: self.account_email,
            },
            created_at_ms: self.created_at_ms,
            updated_at_ms: self.updated_at_ms,
            grant: self.grant_number,
            oauth: match (self.oauth_client_id, self.resource, self.token_endpoint) {
                (Some(client), Some(resource), Some(token_endpoint)) => Some(McpGrant {
                    client,
                    resource,
                    token_endpoint,
                }),
                _ => None,
            },
            person: self.user_id.map(UserId::from_uuid),
            scope: self.scope,
        })
    }
}

fn provider_column(provider: Provider) -> &'static str {
    match provider {
        Provider::Notion => "notion",
        Provider::GoogleDrive => "google_drive",
        Provider::Mcp => "mcp",
        Provider::OpenaiCodex => "openai_codex",
    }
}

fn provider_from_column(column: &str) -> Result<Provider, StoreError> {
    match column {
        "notion" => Ok(Provider::Notion),
        "google_drive" => Ok(Provider::GoogleDrive),
        "mcp" => Ok(Provider::Mcp),
        "openai_codex" => Ok(Provider::OpenaiCodex),
        _ => Err(sqlx::Error::Decode("unknown provider".into())),
    }
}

/// The readings select only rows in use, so `retired` never reaches here.
fn status_from_column(column: &str) -> Result<CredentialStatus, StoreError> {
    match column {
        "active" => Ok(CredentialStatus::Active),
        "invalid" => Ok(CredentialStatus::Invalid),
        _ => Err(sqlx::Error::Decode("unexpected credential status".into())),
    }
}

/// Inserts the credential, or returns `None` when the Connection already has one in use for the same person (or the
/// workspace's, without a person).
pub async fn insert_credential(
    executor: impl PgExecutor<'_>,
    new: NewCredential<'_>,
) -> Result<Option<CredentialId>, StoreError> {
    let id: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO credential (id, workspace_id, connection_id, provider, encrypted_access_token,
           encrypted_refresh_token, key_version, access_token_expires_at, account_id, account_name, account_email,
           oauth_client_id, resource, token_endpoint, user_id, scope)
         VALUES ($1, $2, $3, $4, $5, $6, $7, to_timestamp($8::bigint / 1000.0), $9, $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (workspace_id, connection_id, user_id) WHERE status <> 'retired' DO NOTHING
         RETURNING id",
    )
    .bind(CredentialId::new_v7().uuid())
    .bind(new.workspace.uuid())
    .bind(new.connection.uuid())
    .bind(provider_column(new.provider))
    .bind(&new.tokens.access_token)
    .bind(&new.tokens.refresh_token)
    .bind(new.tokens.key_version)
    .bind(new.tokens.access_token_expires_at_ms)
    .bind(&new.account.id)
    .bind(&new.account.name)
    .bind(&new.account.email)
    .bind(new.oauth.map(|grant| grant.client))
    .bind(new.oauth.map(|grant| grant.resource.as_str()))
    .bind(new.oauth.map(|grant| grant.token_endpoint.as_str()))
    .bind(new.person.map(|person| person.uuid()))
    .bind(new.scope)
    .fetch_optional(executor)
    .await?;
    Ok(id.map(CredentialId::from_uuid))
}

pub async fn find_credential(
    executor: impl PgExecutor<'_>,
    workspace: WorkspaceId,
    credential: CredentialId,
) -> Result<Option<CredentialRow>, StoreError> {
    let record: Option<CredentialRecord> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM credential WHERE workspace_id = $1 AND id = $2 AND status <> 'retired'"
    ))
    .bind(workspace.uuid())
    .bind(credential.uuid())
    .fetch_optional(executor)
    .await?;
    record.map(CredentialRecord::into_row).transpose()
}

/// The credential in use of a Connection's workspace connection, without a person (#673), if it has one.
pub async fn find_credential_of_connection(
    pool: &PgPool,
    workspace: WorkspaceId,
    connection: ConnectionId,
) -> Result<Option<CredentialRow>, StoreError> {
    let record: Option<CredentialRecord> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM credential
         WHERE workspace_id = $1 AND connection_id = $2 AND user_id IS NULL AND status <> 'retired'"
    ))
    .bind(workspace.uuid())
    .bind(connection.uuid())
    .fetch_optional(pool)
    .await?;
    record.map(CredentialRecord::into_row).transpose()
}

/// The Connection of a credential in use, what its tokens are sealed for, and its provider, which says what tokens it
/// may hold. Only a workspace's credential (#673): a person's own account changes only by a new authorization of
/// theirs, so a replacement of one is answered as for a credential that does not exist.
pub async fn find_connection(
    pool: &PgPool,
    workspace: WorkspaceId,
    credential: CredentialId,
) -> Result<Option<(ConnectionId, Provider)>, StoreError> {
    let found: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT connection_id, provider FROM credential
         WHERE workspace_id = $1 AND id = $2 AND user_id IS NULL AND status <> 'retired'",
    )
    .bind(workspace.uuid())
    .bind(credential.uuid())
    .fetch_optional(pool)
    .await?;
    found
        .map(|(connection, provider)| Ok((ConnectionId::from_uuid(connection), provider_from_column(&provider)?)))
        .transpose()
}

/// What a replacement did: the credential replaced, the grant it holds instead of the one named, or none in use.
pub enum Replaced {
    // Boxed, so the enum stays small (clippy::large_enum_variant).
    Done(Box<CredentialRow>),
    Superseded(i64),
    Gone,
}

/// Puts new tokens and account in a credential in use, sealed for `connection`, and makes it active again: the tokens of
/// a new authorization, so the grant is the next one (#255). With `grant`, only while it still holds it (#382): a
/// replacement late behind a newer one is refused, so the vault keeps the tokens whose account the API recorded last. A
/// reconnection names none, since the API tells the newer of two by the grant each one returns.
pub async fn replace_tokens(
    pool: &PgPool,
    workspace: WorkspaceId,
    credential: CredentialId,
    connection: ConnectionId,
    grant: Option<i64>,
    tokens: SealedTokens,
    account: &ConnectedAccount,
) -> Result<Replaced, StoreError> {
    // The Connection in the condition: the tokens were sealed for it, and a row of another one must not take them.
    let record: Option<CredentialRecord> = sqlx::query_as(&format!(
        "UPDATE credential SET encrypted_access_token = $4, encrypted_refresh_token = $5, key_version = $6,
           access_token_expires_at = to_timestamp($7::bigint / 1000.0), account_id = $8, account_name = $9,
           account_email = $10, status = 'active', grant_number = grant_number + 1, updated_at = now()
         WHERE workspace_id = $1 AND id = $2 AND connection_id = $3 AND user_id IS NULL AND status <> 'retired'
           AND ($11::bigint IS NULL OR grant_number = $11)
         RETURNING {COLUMNS}"
    ))
    .bind(workspace.uuid())
    .bind(credential.uuid())
    .bind(connection.uuid())
    .bind(&tokens.access_token)
    .bind(&tokens.refresh_token)
    .bind(tokens.key_version)
    .bind(tokens.access_token_expires_at_ms)
    .bind(&account.id)
    .bind(&account.name)
    .bind(&account.email)
    .bind(grant)
    .fetch_optional(pool)
    .await?;
    if let Some(record) = record {
        return Ok(Replaced::Done(Box::new(record.into_row()?)));
    }
    // Nothing changed, so which condition failed only tells the caller why; the grant read now may be newer still.
    if grant.is_none() {
        return Ok(Replaced::Gone);
    }
    Ok(match find_credential(pool, workspace, credential).await? {
        Some(row) if row.connection == connection && row.person.is_none() => Replaced::Superseded(row.grant),
        _ => Replaced::Gone,
    })
}

/// Marks a credential in use as retired (ADR-0024) and wipes its tokens in the same write (#628, ADR-0077): the row
/// stays, without a secret. Returns when, or `None` when there was none.
pub async fn retire_credential(
    pool: &PgPool,
    workspace: WorkspaceId,
    credential: CredentialId,
    person: Option<UserId>,
) -> Result<Option<i64>, StoreError> {
    // #673 (ADR-0077): retiring the workspace's connection retires the personal accounts of its Connection, which reuse
    // its client; retiring a person's retires only theirs.
    let retired: Vec<(Uuid, i64, Uuid, Option<Uuid>)> = sqlx::query_as(
        "WITH target AS (
           SELECT connection_id, user_id FROM credential
           WHERE workspace_id = $1 AND id = $2 AND user_id IS NOT DISTINCT FROM $3 AND status <> 'retired'
         )
         UPDATE credential SET status = 'retired', retired_at = now(), updated_at = now(),
           encrypted_access_token = NULL, encrypted_refresh_token = NULL
         FROM target
         WHERE credential.workspace_id = $1 AND credential.status <> 'retired'
           AND (credential.id = $2 OR (target.user_id IS NULL AND credential.connection_id = target.connection_id))
         RETURNING credential.id, (extract(epoch FROM credential.retired_at) * 1000)::bigint, credential.connection_id,
           credential.user_id",
    )
    .bind(workspace.uuid())
    .bind(credential.uuid())
    .bind(person.map(|person| person.uuid()))
    .fetch_all(pool)
    .await?;
    let Some((_, retired_at, connection, person)) = retired.into_iter().find(|(id, ..)| *id == credential.uuid())
    else {
        return Ok(None);
    };
    if person.is_none() {
        // #673: the personal authorizations started on the Connection end with it, and exchange nothing.
        sqlx::query(
            "DELETE FROM oauth_authorization WHERE workspace_id = $1 AND connection_id = $2 AND user_id IS NOT NULL",
        )
        .bind(workspace.uuid())
        .bind(connection)
        .execute(pool)
        .await?;
    }
    Ok(Some(retired_at))
}

/// Holds the credential's lock until the transaction ends (#247): one renewal at a time per credential, also across
/// replicas. An advisory lock, so the row stays readable; it is released by the commit, or by the rollback of a request
/// that was dropped halfway.
pub async fn lock_credential(executor: impl PgExecutor<'_>, credential: CredentialId) -> Result<(), StoreError> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('credential:' || $1::text, 0))")
        .bind(credential.uuid())
        .execute(executor)
        .await?;
    Ok(())
}

/// Puts the renewed tokens in an active credential, sealed for `connection`, if it still holds `renewed_with`, the
/// sealed refresh token the renewal used. A replacement while the provider answered changed it (ADR-0043); `None` then,
/// and the renewal is discarded. The sealed value has a random nonce, so the same token sealed again does not match.
pub async fn update_refreshed_tokens(
    executor: impl PgExecutor<'_>,
    workspace: WorkspaceId,
    credential: CredentialId,
    connection: ConnectionId,
    renewed_with: &[u8],
    tokens: SealedTokens,
) -> Result<Option<()>, StoreError> {
    let updated = sqlx::query(
        "UPDATE credential SET encrypted_access_token = $5, encrypted_refresh_token = $6, key_version = $7,
           access_token_expires_at = to_timestamp($8::bigint / 1000.0), updated_at = now()
         WHERE workspace_id = $1 AND id = $2 AND connection_id = $3 AND encrypted_refresh_token = $4
           AND status = 'active'",
    )
    .bind(workspace.uuid())
    .bind(credential.uuid())
    .bind(connection.uuid())
    .bind(renewed_with)
    .bind(&tokens.access_token)
    .bind(&tokens.refresh_token)
    .bind(tokens.key_version)
    .bind(tokens.access_token_expires_at_ms)
    .execute(executor)
    .await?;
    Ok((updated.rows_affected() == 1).then_some(()))
}

/// The provider no longer takes the credential's tokens: it stays `invalid` until the Owner reconnects (ADR-0043).
/// Only while it holds `refused`, the sealed refresh token the provider refused; `None` when a replacement changed it.
pub async fn mark_invalid(
    executor: impl PgExecutor<'_>,
    workspace: WorkspaceId,
    credential: CredentialId,
    refused: &[u8],
) -> Result<Option<()>, StoreError> {
    let updated = sqlx::query(
        "UPDATE credential SET status = 'invalid', updated_at = now()
         WHERE workspace_id = $1 AND id = $2 AND encrypted_refresh_token = $3 AND status = 'active'",
    )
    .bind(workspace.uuid())
    .bind(credential.uuid())
    .bind(refused)
    .execute(executor)
    .await?;
    Ok((updated.rows_affected() == 1).then_some(()))
}

/// The API marks a credential in use invalid (#255) while it still holds the tokens of `grant`, the authorization it
/// refused. A renewal keeps the grant, so its tokens go too; a reconnection or a replacement since then is another
/// grant, and the credential stays as it is. Whether it was marked.
pub async fn invalidate_grant(
    pool: &PgPool,
    workspace: WorkspaceId,
    credential: CredentialId,
    grant: i64,
) -> Result<bool, StoreError> {
    let updated = sqlx::query(
        // #673: only a workspace's credential; a person's own account is not the API's to mark.
        "UPDATE credential SET status = 'invalid', updated_at = now()
         WHERE workspace_id = $1 AND id = $2 AND user_id IS NULL AND status <> 'retired' AND grant_number = $3",
    )
    .bind(workspace.uuid())
    .bind(credential.uuid())
    .bind(grant)
    .execute(pool)
    .await?;
    Ok(updated.rows_affected() == 1)
}
