//! The vault's use cases. Each one takes the workspace from the request and passes it to every query; the HTTP layer
//! authorizes the caller, calls one of these and maps the result. Tokens are sealed here, before the store sees
//! them, and opened here only for the reading of the access token. The OAuth flow and the renewal have modules of
//! their own; here are the vault, its errors and the storage of a credential.

use std::fmt;
use std::time::{SystemTime, UNIX_EPOCH};

use opentelemetry::metrics::Counter;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

use crate::cipher::{Cipher, CipherError, Context, Field};
use crate::config::Config;
use crate::contract::{
    AccessTokenResponse, ConnectedAccount, CredentialMetadata, CredentialRequest, InvalidateCredentialRequest,
    InvalidateCredentialResponse, Provider, ReplaceTokensRequest, RetireCredentialResponse, Secret,
    StoreCredentialRequest, StoreCredentialResponse, Tokens,
};
use crate::ids::{ConnectionId, CredentialId, UserId, WorkspaceId};
use crate::mcp_oauth::McpOAuth;
use crate::oauth::{OAuth, OAuthError};
use crate::store::{self, CredentialRow, NewCredential, SealedTokens, StoreError};

mod device_authorization;
mod mcp_authorization;
mod mcp_connection;
mod oauth_flow;
mod renewal;

/// Every text field of a credential stays far below this; a longer one is a mistake of the caller.
const MAX_FIELD_BYTES: usize = 16 * 1024;

#[derive(Debug)]
pub enum VaultError {
    InvalidRequest(String),
    NotFound,
    Exists,
    /// The provider stopped accepting the tokens; the Owner has to reconnect.
    Invalid,
    Store(StoreError),
    Seal(CipherError),
    /// A stored value that does not open: copied from another row, tampered with, or sealed with another key.
    Open(CredentialId, CipherError),
    /// The vault has no OAuth client for the provider.
    ProviderNotConfigured,
    /// The provider did not take the code.
    CodeRefused,
    /// The provider did not answer as OAuth says; the reason, never the answer.
    ProviderUnavailable(&'static str),
    /// A reconnection asked for the credential's account, and the provider authorized another (#255), which the refusal
    /// names (#298): its id, name and email, never a token.
    AccountMismatch(ConnectedAccount),
    /// #382: a replacement named a grant the credential no longer holds; the one it holds now.
    Superseded(i64),
    /// #382: the caller may not read the tokens of this credential's provider.
    Forbidden,
    /// #621: the MCP server, or an address its metadata names, is not one the vault may call.
    AddressRefused,
    /// #621: the authorization server registers no client, and the catalog gave none.
    RegistrationUnavailable,
    /// #628: no authorization of the workspace has the state, for the Connection, still in time.
    AuthorizationNotFound,
}

impl fmt::Display for VaultError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidRequest(detail) => write!(f, "invalid request: {detail}"),
            Self::NotFound => write!(f, "credential not found"),
            Self::Exists => write!(f, "the Connection already has a credential"),
            Self::Invalid => write!(f, "the credential is invalid"),
            Self::Store(error) => write!(f, "postgres: {}", store_error_kind(error)),
            Self::Seal(error) => write!(f, "{error}"),
            Self::Open(credential, error) => write!(f, "{credential}: {error}"),
            Self::ProviderNotConfigured => write!(f, "the provider is not configured"),
            Self::CodeRefused => write!(f, "the provider refused the code"),
            Self::ProviderUnavailable(reason) => write!(f, "provider unavailable: {reason}"),
            Self::AccountMismatch(_) => write!(f, "the provider authorized another account"),
            Self::Superseded(grant) => write!(f, "the credential holds grant {grant} now"),
            Self::Forbidden => write!(f, "the caller may not read this provider's tokens"),
            Self::AddressRefused => write!(f, "the server's address is refused"),
            Self::RegistrationUnavailable => write!(f, "the authorization server registers no client"),
            Self::AuthorizationNotFound => write!(f, "authorization not found"),
        }
    }
}

/// The kind of a database error, never its message: a constraint message can quote the values of the row.
fn store_error_kind(error: &StoreError) -> String {
    match error {
        sqlx::Error::Database(db) => format!("database error {}", db.code().unwrap_or_default()),
        sqlx::Error::PoolTimedOut => "pool timed out".to_string(),
        sqlx::Error::RowNotFound => "row not found".to_string(),
        _ => "request failed".to_string(),
    }
}

impl From<StoreError> for VaultError {
    fn from(error: StoreError) -> Self {
        Self::Store(error)
    }
}

impl From<OAuthError> for VaultError {
    fn from(error: OAuthError) -> Self {
        match error {
            OAuthError::NotConfigured => Self::ProviderNotConfigured,
            OAuthError::Refused { .. } => Self::CodeRefused,
            OAuthError::Unavailable(reason) => Self::ProviderUnavailable(reason),
        }
    }
}

pub struct Vault {
    pool: PgPool,
    cipher: Cipher,
    oauth: OAuth,
    mcp_oauth: McpOAuth,
    /// Renewals by provider and outcome: `refreshed`, `invalid` (the provider no longer takes the refresh token),
    /// `failed` (it did not answer) or `superseded` (a replacement came first and the renewal was dropped). Never with
    /// an id or a value.
    refreshes: Counter<u64>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
}

impl Vault {
    /// Connects to the vault's database and applies its migrations, each one in a transaction, under sqlx's lock.
    pub async fn start(config: &Config) -> Result<Self, Box<dyn std::error::Error>> {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .connect(&config.database_url)
            .await
            .map_err(|error| format!("postgres: {}", store_error_kind(&error)))?;
        sqlx::migrate!("./migrations").run(&pool).await?;
        let refreshes = opentelemetry::global::meter("agora-credentials")
            .u64_counter("credentials.refreshes")
            .with_description("Renewals of an access token, by provider and outcome")
            .build();
        Ok(Self {
            pool,
            cipher: Cipher::from_environment_key(&config.encryption_key),
            oauth: OAuth::new(config.providers.clone())?,
            mcp_oauth: McpOAuth::new(config.mcp_allowed_hosts.clone()),
            refreshes,
        })
    }

    pub async fn health(&self) -> Result<(), VaultError> {
        sqlx::query("SELECT 1").execute(&self.pool).await?;
        Ok(())
    }

    pub async fn store(&self, request: StoreCredentialRequest) -> Result<StoreCredentialResponse, VaultError> {
        check_account(&request.account)?;
        check_tokens_of(request.provider, &request.tokens)?;
        let tokens = self.seal(request.workspace_id, request.connection_id, None, &request.tokens)?;
        let inserted = store::insert_credential(
            &self.pool,
            NewCredential {
                workspace: request.workspace_id,
                connection: request.connection_id,
                provider: request.provider,
                tokens,
                account: &request.account,
                oauth: None,
                person: None,
                scope: None,
            },
        )
        .await?;
        if let Some(id) = inserted {
            return Ok(StoreCredentialResponse { credential_id: id });
        }
        // ADR-0004: a caller that lost the answer sends the same request again and gets the same credential. A
        // different request is a second credential for the Connection, refused so it does not replace the first.
        let existing = store::find_credential_of_connection(&self.pool, request.workspace_id, request.connection_id)
            .await?
            .ok_or(VaultError::Exists)?;
        if !self.holds(&existing, request.workspace_id, &request)? {
            return Err(VaultError::Exists);
        }
        Ok(StoreCredentialResponse {
            credential_id: existing.id,
        })
    }

    /// Whether `row` holds what `request` asks to store. The sealed values have random nonces, so the tokens are
    /// compared opened.
    fn holds(
        &self,
        row: &CredentialRow,
        workspace: WorkspaceId,
        request: &StoreCredentialRequest,
    ) -> Result<bool, VaultError> {
        if row.provider != request.provider
            || row.account != request.account
            || row.access_token_expires_at_ms != request.tokens.access_token_expires_at_ms
        {
            return Ok(false);
        }
        let open = |sealed: &[u8], field| {
            let context = Context {
                workspace,
                connection: row.connection,
                person: row.person,
                field,
            };
            self.cipher
                .open(row.key_version, sealed, &context)
                .map_err(|error| VaultError::Open(row.id, error))
        };
        let access_token = open(&row.encrypted_access_token, Field::AccessToken)?;
        let refresh_token = row
            .encrypted_refresh_token
            .as_deref()
            .map(|sealed| open(sealed, Field::RefreshToken))
            .transpose()?;
        let requested_refresh_token = request.tokens.refresh_token.as_ref().map(Secret::expose);
        Ok(access_token == request.tokens.access_token.expose() && refresh_token.as_deref() == requested_refresh_token)
    }

    pub async fn metadata(&self, request: CredentialRequest) -> Result<CredentialMetadata, VaultError> {
        let row = store::find_credential(&self.pool, request.workspace_id, request.credential_id)
            .await?
            .filter(|row| row.person == request.user_id)
            .ok_or(VaultError::NotFound)?;
        Ok(metadata(row))
    }

    fn open(
        &self,
        row: &CredentialRow,
        workspace: WorkspaceId,
        sealed: &[u8],
        field: Field,
    ) -> Result<String, VaultError> {
        let context = Context {
            workspace,
            connection: row.connection,
            person: row.person,
            field,
        };
        self.cipher
            .open(row.key_version, sealed, &context)
            .map_err(|error| VaultError::Open(row.id, error))
    }

    fn open_access_token(
        &self,
        row: &CredentialRow,
        workspace: WorkspaceId,
    ) -> Result<AccessTokenResponse, VaultError> {
        let access_token = self.open(row, workspace, &row.encrypted_access_token, Field::AccessToken)?;
        Ok(AccessTokenResponse {
            access_token: Secret::new(access_token),
            access_token_expires_at_ms: row.access_token_expires_at_ms,
            grant: row.grant,
        })
    }

    pub async fn replace_tokens(&self, request: ReplaceTokensRequest) -> Result<CredentialMetadata, VaultError> {
        check_account(&request.account)?;
        let (connection, provider) = store::find_connection(&self.pool, request.workspace_id, request.credential_id)
            .await?
            .ok_or(VaultError::NotFound)?;
        // #382: the same rule as at the store: a Tool's token is replaced alone, or the Run Worker would try to renew it.
        check_tokens_of(provider, &request.tokens)?;
        let tokens = self.seal(request.workspace_id, connection, None, &request.tokens)?;
        let replaced = store::replace_tokens(
            &self.pool,
            request.workspace_id,
            request.credential_id,
            connection,
            Some(request.grant),
            tokens,
            &request.account,
        )
        .await?;
        match replaced {
            store::Replaced::Done(row) => Ok(metadata(*row)),
            store::Replaced::Superseded(grant) => Err(VaultError::Superseded(grant)),
            store::Replaced::Gone => Err(VaultError::NotFound),
        }
    }

    /// Marks the credential invalid while it holds the tokens of `grant` (#255), renewed or not; a credential reconnected
    /// since, or that this workspace has not, stays as it is.
    pub async fn invalidate(
        &self,
        request: InvalidateCredentialRequest,
    ) -> Result<InvalidateCredentialResponse, VaultError> {
        let invalidated =
            store::invalidate_grant(&self.pool, request.workspace_id, request.credential_id, request.grant).await?;
        Ok(InvalidateCredentialResponse { invalidated })
    }

    pub async fn retire(&self, request: CredentialRequest) -> Result<RetireCredentialResponse, VaultError> {
        let retired_at_ms =
            store::retire_credential(&self.pool, request.workspace_id, request.credential_id, request.user_id)
                .await?
                .ok_or(VaultError::NotFound)?;
        Ok(RetireCredentialResponse {
            credential_id: request.credential_id,
            retired_at_ms,
        })
    }

    /// Seals the tokens in their place: the workspace, the Connection and, for a personal credential (#673), the person.
    fn seal(
        &self,
        workspace: WorkspaceId,
        connection: ConnectionId,
        person: Option<UserId>,
        tokens: &Tokens,
    ) -> Result<SealedTokens, VaultError> {
        let refresh_token = tokens.refresh_token.as_ref();
        for token in std::iter::once(&tokens.access_token).chain(refresh_token) {
            if token.expose().len() > MAX_FIELD_BYTES {
                return Err(VaultError::InvalidRequest(format!(
                    "a token is longer than {MAX_FIELD_BYTES} bytes"
                )));
            }
        }
        let context = |field| Context {
            workspace,
            connection,
            person,
            field,
        };
        let access_token = self
            .cipher
            .seal(tokens.access_token.expose(), &context(Field::AccessToken))
            .map_err(VaultError::Seal)?;
        let refresh_token = refresh_token
            .map(|token| self.cipher.seal(token.expose(), &context(Field::RefreshToken)))
            .transpose()
            .map_err(VaultError::Seal)?;
        Ok(SealedTokens {
            access_token,
            refresh_token,
            key_version: self.cipher.version(),
            access_token_expires_at_ms: tokens.access_token_expires_at_ms,
        })
    }
}

/// #382: a Tool's token is kept alone, as the Owner gave it: nothing renews it and it has no end the vault knows.
/// #1165 (ADR-0133): a subscription's tokens come only from its device code and the vault's renewal, never from a
/// caller.
fn check_tokens_of(provider: Provider, tokens: &Tokens) -> Result<(), VaultError> {
    if provider == Provider::OpenaiCodex {
        return Err(VaultError::InvalidRequest(
            "a subscription's tokens come only from its device code".to_string(),
        ));
    }
    if provider == Provider::Mcp && (tokens.refresh_token.is_some() || tokens.access_token_expires_at_ms.is_some()) {
        return Err(VaultError::InvalidRequest(
            "an mcp credential holds only its token: no refresh token, no expiry".to_string(),
        ));
    }
    Ok(())
}

fn check_account(account: &ConnectedAccount) -> Result<(), VaultError> {
    if account.id.trim().is_empty() {
        return Err(VaultError::InvalidRequest("account.id is empty".to_string()));
    }
    let fields = [Some(&account.id), account.name.as_ref(), account.email.as_ref()];
    if fields.into_iter().flatten().any(|field| field.len() > MAX_FIELD_BYTES) {
        return Err(VaultError::InvalidRequest(format!(
            "an account field is longer than {MAX_FIELD_BYTES} bytes"
        )));
    }
    Ok(())
}

fn metadata(row: CredentialRow) -> CredentialMetadata {
    CredentialMetadata {
        credential_id: row.id,
        connection_id: row.connection,
        provider: row.provider,
        status: row.status,
        account: row.account,
        has_refresh_token: row.encrypted_refresh_token.is_some(),
        access_token_expires_at_ms: row.access_token_expires_at_ms,
        created_at_ms: row.created_at_ms,
        updated_at_ms: row.updated_at_ms,
        grant: row.grant,
    }
}
