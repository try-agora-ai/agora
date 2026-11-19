//! The reading of the access token by a Connector, and its renewal at the provider when it is about to end (#247).

use opentelemetry::KeyValue;

use super::{Vault, VaultError, now_ms};
use crate::cipher::Field;
use crate::contract::{AccessTokenResponse, CredentialRequest, CredentialStatus, Provider, Secret, Tokens};
use crate::ids::{CredentialId, WorkspaceId};
use crate::mcp_oauth::Target;
use crate::oauth::OAuthError;
use crate::store::{self, CredentialRow};

/// An access token this close to its end is renewed before it is handed out, so a Connector never starts a call with a
/// token about to lapse (#247).
const REFRESH_MARGIN_MS: i64 = 5 * 60_000;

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
        Provider::Mcp => "mcp",
        Provider::OpenaiCodex => "openai_codex",
    }
}

impl Vault {
    /// The access token for a Connector, renewed first when it is about to end, or a Tool's for the Run Worker (#382).
    /// Only of a provider `may_read` takes; an `invalid` credential is not read.
    pub async fn access_token(
        &self,
        request: CredentialRequest,
        may_read: impl Fn(Provider) -> bool,
    ) -> Result<AccessTokenResponse, VaultError> {
        let row = store::find_credential(&self.pool, request.workspace_id, request.credential_id)
            .await?
            .filter(|row| row.person == request.user_id)
            .ok_or(VaultError::NotFound)?;
        if !may_read(row.provider) {
            return Err(VaultError::Forbidden);
        }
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
    /// most its timeout: it is the credential's alone, and nothing else waits on it. A replacement does not wait for it
    /// either; the renewal writes only over the refresh token it used, and otherwise hands out what replaced it.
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
        let Some(sealed_refresh_token) = row.encrypted_refresh_token.as_deref() else {
            return self.open_access_token(&row, workspace);
        };
        let refresh_token = Secret::new(self.open(&row, workspace, sealed_refresh_token, Field::RefreshToken)?);
        let provider = provider_name(row.provider);
        let renewed = match &row.oauth {
            // #628 (ADR-0077): an MCP server's tokens are renewed with the client and the resource they came from.
            Some(grant) => {
                let client = self.token_client(&mut tx, workspace, grant.client).await?;
                self.mcp_oauth
                    .refresh(
                        &Target {
                            token_endpoint: &grant.token_endpoint,
                            resource: &grant.resource,
                        },
                        &client,
                        &refresh_token,
                        now,
                    )
                    .await
            }
            None => self.oauth.refresh(row.provider, &refresh_token, now).await,
        };
        match renewed {
            Ok(refreshed) => {
                let tokens = Tokens {
                    access_token: refreshed.access_token,
                    // A provider that keeps the refresh token answers without one; it is sealed again with the key of
                    // now, as the two tokens of a row share one key version.
                    refresh_token: Some(refreshed.refresh_token.unwrap_or(refresh_token)),
                    access_token_expires_at_ms: refreshed.access_token_expires_at_ms,
                };
                let sealed = self.seal(workspace, row.connection, row.person, &tokens)?;
                let written = store::update_refreshed_tokens(
                    &mut *tx,
                    workspace,
                    credential,
                    row.connection,
                    sealed_refresh_token,
                    sealed,
                )
                .await?;
                if written.is_none() {
                    return self.superseded(tx, workspace, credential, provider).await;
                }
                tx.commit().await?;
                self.record_refresh(credential, provider, "refreshed");
                Ok(AccessTokenResponse {
                    access_token: tokens.access_token,
                    access_token_expires_at_ms: tokens.access_token_expires_at_ms,
                    grant: row.grant,
                })
            }
            Err(OAuthError::Refused { invalid_grant: true }) => {
                let marked = store::mark_invalid(&mut *tx, workspace, credential, sealed_refresh_token).await?;
                if marked.is_none() {
                    return self.superseded(tx, workspace, credential, provider).await;
                }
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

    /// The credential was replaced while the provider answered: the renewal of the old tokens is dropped, and the reader
    /// gets what replaced them, read again in the same transaction.
    async fn superseded(
        &self,
        mut tx: sqlx::Transaction<'_, sqlx::Postgres>,
        workspace: WorkspaceId,
        credential: CredentialId,
        provider: &'static str,
    ) -> Result<AccessTokenResponse, VaultError> {
        let row = store::find_credential(&mut *tx, workspace, credential)
            .await?
            .ok_or(VaultError::NotFound)?;
        tx.commit().await?;
        self.record_refresh(credential, provider, "superseded");
        if row.status == CredentialStatus::Invalid {
            return Err(VaultError::Invalid);
        }
        self.open_access_token(&row, workspace)
    }

    fn record_refresh(&self, credential: CredentialId, provider: &'static str, outcome: &'static str) {
        self.refreshes.add(
            1,
            &[KeyValue::new("provider", provider), KeyValue::new("outcome", outcome)],
        );
        tracing::info!(credential = %credential, provider, outcome, "access token renewal");
    }
}
