//! The vault's use cases. Each one takes the workspace from the request and passes it to every query; the HTTP layer
//! authorizes the caller, calls one of these and maps the result. Tokens are sealed here, before the store sees
//! them, and opened here only for the reading of the access token.

use std::fmt;
use std::time::{SystemTime, UNIX_EPOCH};

use opentelemetry::KeyValue;
use opentelemetry::metrics::Counter;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

use crate::cipher::{Cipher, CipherError, Context, Field};
use crate::config::Config;
use crate::contract::{
    AccessTokenResponse, AuthorizationUrlRequest, AuthorizationUrlResponse, ConnectRequest, ConnectResponse,
    ConnectedAccount, CredentialMetadata, CredentialRequest, CredentialStatus, Provider, ReplaceTokensRequest,
    RetireCredentialResponse, Secret, StoreCredentialRequest, StoreCredentialResponse, Tokens,
};
use crate::ids::{ConnectionId, CredentialId, WorkspaceId};
use crate::oauth::{OAuth, OAuthError};
use crate::store::{self, CredentialRow, NewCredential, SealedTokens, StoreError};

/// An access token this close to its end is renewed before it is handed out, so a Connector never starts a call with a
/// token about to lapse (#247).
const REFRESH_MARGIN_MS: i64 = 5 * 60_000;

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
    /// Renewals by provider and outcome: `refreshed`, `invalid` (the provider no longer takes the refresh token) or
    /// `failed` (it did not answer). Never with an id or a value.
    refreshes: Counter<u64>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
}

/// Whether the access token is to be renewed before it is handed out: it ends within the margin, and there is a refresh
/// token to renew it with. A token without an end (Notion's, until it gives one) is never renewed.
fn needs_refresh(row: &CredentialRow, now_ms: i64) -> bool {
    row.encrypted_refresh_token.is_some()
        && row
            .access_token_expires_at_ms
            .is_some_and(|expires_at| expires_at - now_ms < REFRESH_MARGIN_MS)
}

fn provider_name(provider: Provider) -> &'static str {
    match provider {
        Provider::Notion => "notion",
        Provider::GoogleDrive => "google_drive",
    }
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
            refreshes,
        })
    }

    /// The provider's address where an Owner authorizes, with the state the API keeps.
    pub fn authorization_url(&self, request: AuthorizationUrlRequest) -> Result<AuthorizationUrlResponse, VaultError> {
        check_redirect(&request.redirect_uri)?;
        let authorization_url =
            self.oauth
                .authorization_url(request.provider, request.state.expose(), &request.redirect_uri)?;
        Ok(AuthorizationUrlResponse { authorization_url })
    }

    /// Exchanges the code at the provider, reads the account that authorized, and keeps the tokens as the credential of
    /// the Connection. The tokens never leave the vault; the API gets the credential's id and the account.
    pub async fn connect(&self, request: ConnectRequest) -> Result<ConnectResponse, VaultError> {
        check_redirect(&request.redirect_uri)?;
        let granted = self
            .oauth
            .exchange(request.provider, &request.code, &request.redirect_uri, now_ms())
            .await?;
        let stored = self
            .store(StoreCredentialRequest {
                workspace_id: request.workspace_id,
                connection_id: request.connection_id,
                provider: request.provider,
                tokens: Tokens {
                    access_token: granted.access_token,
                    refresh_token: granted.refresh_token,
                    access_token_expires_at_ms: granted.access_token_expires_at_ms,
                },
                account: granted.account.clone(),
            })
            .await?;
        Ok(ConnectResponse {
            credential_id: stored.credential_id,
            account: granted.account,
        })
    }

    pub async fn health(&self) -> Result<(), VaultError> {
        sqlx::query("SELECT 1").execute(&self.pool).await?;
        Ok(())
    }

    pub async fn store(&self, request: StoreCredentialRequest) -> Result<StoreCredentialResponse, VaultError> {
        check_account(&request.account)?;
        let tokens = self.seal(request.workspace_id, request.connection_id, &request.tokens)?;
        let inserted = store::insert_credential(
            &self.pool,
            NewCredential {
                workspace: request.workspace_id,
                connection: request.connection_id,
                provider: request.provider,
                tokens,
                account: &request.account,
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
            .ok_or(VaultError::NotFound)?;
        Ok(metadata(row))
    }

    /// The access token for a Connector, renewed first when it is about to end. An `invalid` credential is not read.
    pub async fn access_token(&self, request: CredentialRequest) -> Result<AccessTokenResponse, VaultError> {
        let row = store::find_credential(&self.pool, request.workspace_id, request.credential_id)
            .await?
            .ok_or(VaultError::NotFound)?;
        if row.status == CredentialStatus::Invalid {
            return Err(VaultError::Invalid);
        }
        if !needs_refresh(&row, now_ms()) {
            return self.open_access_token(&row, request.workspace_id);
        }
        self.refresh(request.workspace_id, request.credential_id).await
    }

    /// Renews the access token under the credential's lock. Whoever waited for the lock reads the row again and finds it
    /// renewed already, so readers at the same time renew once. The lock is held through the call to the provider, at
    /// most its timeout: it is the credential's alone, and nothing else waits on it.
    async fn refresh(
        &self,
        workspace: WorkspaceId,
        credential: CredentialId,
    ) -> Result<AccessTokenResponse, VaultError> {
        let mut tx = self.pool.begin().await?;
        store::lock_credential(&mut *tx, credential).await?;
        let row = store::find_credential(&mut *tx, workspace, credential)
            .await?
            .ok_or(VaultError::NotFound)?;
        if row.status == CredentialStatus::Invalid {
            return Err(VaultError::Invalid);
        }
        let now = now_ms();
        if !needs_refresh(&row, now) {
            return self.open_access_token(&row, workspace);
        }
        let refresh_token = match &row.encrypted_refresh_token {
            Some(sealed) => Secret::new(self.open(&row, workspace, sealed, Field::RefreshToken)?),
            None => return self.open_access_token(&row, workspace),
        };
        let provider = provider_name(row.provider);
        match self.oauth.refresh(row.provider, &refresh_token, now).await {
            Ok(refreshed) => {
                let tokens = Tokens {
                    access_token: refreshed.access_token,
                    // A provider that keeps the refresh token answers without one; it is sealed again with the key of
                    // now, as the two tokens of a row share one key version.
                    refresh_token: Some(refreshed.refresh_token.unwrap_or(refresh_token)),
                    access_token_expires_at_ms: refreshed.access_token_expires_at_ms,
                };
                let sealed = self.seal(workspace, row.connection, &tokens)?;
                store::update_refreshed_tokens(&mut *tx, workspace, credential, row.connection, sealed)
                    .await?
                    .ok_or(VaultError::NotFound)?;
                tx.commit().await?;
                self.record_refresh(credential, provider, "refreshed");
                Ok(AccessTokenResponse {
                    access_token: tokens.access_token,
                    access_token_expires_at_ms: tokens.access_token_expires_at_ms,
                })
            }
            Err(OAuthError::Refused { invalid_grant: true }) => {
                store::mark_invalid(&mut *tx, workspace, credential).await?;
                tx.commit().await?;
                self.record_refresh(credential, provider, "invalid");
                Err(VaultError::Invalid)
            }
            Err(error) => {
                self.record_refresh(credential, provider, "failed");
                // The token in hand still works until its end: a provider down for a moment does not stop a sync.
                if row
                    .access_token_expires_at_ms
                    .is_some_and(|expires_at| expires_at > now)
                {
                    return self.open_access_token(&row, workspace);
                }
                Err(match error {
                    OAuthError::Unavailable(reason) => VaultError::ProviderUnavailable(reason),
                    OAuthError::NotConfigured => VaultError::ProviderNotConfigured,
                    OAuthError::Refused { .. } => VaultError::ProviderUnavailable("the provider refused the renewal"),
                })
            }
        }
    }

    fn record_refresh(&self, credential: CredentialId, provider: &'static str, outcome: &'static str) {
        self.refreshes.add(
            1,
            &[KeyValue::new("provider", provider), KeyValue::new("outcome", outcome)],
        );
        tracing::info!(credential = %credential, provider, outcome, "access token renewal");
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
        })
    }

    pub async fn replace_tokens(&self, request: ReplaceTokensRequest) -> Result<CredentialMetadata, VaultError> {
        check_account(&request.account)?;
        let connection = store::find_connection(&self.pool, request.workspace_id, request.credential_id)
            .await?
            .ok_or(VaultError::NotFound)?;
        let tokens = self.seal(request.workspace_id, connection, &request.tokens)?;
        let row = store::replace_tokens(
            &self.pool,
            request.workspace_id,
            request.credential_id,
            connection,
            tokens,
            &request.account,
        )
        .await?
        .ok_or(VaultError::NotFound)?;
        Ok(metadata(row))
    }

    pub async fn retire(&self, request: CredentialRequest) -> Result<RetireCredentialResponse, VaultError> {
        let retired_at_ms = store::retire_credential(&self.pool, request.workspace_id, request.credential_id)
            .await?
            .ok_or(VaultError::NotFound)?;
        Ok(RetireCredentialResponse {
            credential_id: request.credential_id,
            retired_at_ms,
        })
    }

    fn seal(
        &self,
        workspace: WorkspaceId,
        connection: ConnectionId,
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

/// The return address is the API's; the provider checks it against the one registered with the client.
fn check_redirect(redirect_uri: &str) -> Result<(), VaultError> {
    let valid = (redirect_uri.starts_with("https://") || redirect_uri.starts_with("http://"))
        && redirect_uri.len() <= MAX_FIELD_BYTES;
    if !valid {
        return Err(VaultError::InvalidRequest(
            "redirect_uri is not an http or https address".to_string(),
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
    }
}
