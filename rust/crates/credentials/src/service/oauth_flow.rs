//! The OAuth flow (#247): the address where an Owner authorizes, and the exchange of the code for the Connection's
//! credential, new or, for a reconnection (#255), the one it has. The provider's client and the tokens stay in the vault; the API gets the address, then the credential's
//! id and the account.

use super::{MAX_FIELD_BYTES, Vault, VaultError, check_account, now_ms};
use crate::contract::{
    AuthorizationUrlRequest, AuthorizationUrlResponse, ConnectRequest, ConnectResponse, ReconnectRequest,
    ReconnectResponse, StoreCredentialRequest, Tokens,
};
use crate::store;

impl Vault {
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
}

impl Vault {
    /// The reconnection (#255), as Dust's `update` of a connector with a new connection: the code is exchanged at the
    /// provider and its tokens replace the credential's, which keeps its id and becomes active again. With
    /// `same_account`, another account is refused before anything is written, and the credential keeps its tokens. The
    /// replacement is the same as `/replace`: a renewal that was under way does not write over it (ADR-0043).
    pub async fn reconnect(&self, request: ReconnectRequest) -> Result<ReconnectResponse, VaultError> {
        check_redirect(&request.redirect_uri)?;
        let current = store::find_credential(&self.pool, request.workspace_id, request.credential_id)
            .await?
            .ok_or(VaultError::NotFound)?;
        if current.provider != request.provider {
            return Err(VaultError::InvalidRequest(
                "the credential is of another provider".to_string(),
            ));
        }
        let granted = self
            .oauth
            .exchange(request.provider, &request.code, &request.redirect_uri, now_ms())
            .await?;
        // Checked first, so an account refused is one whose fields are within bounds to send back (#298).
        check_account(&granted.account)?;
        if request.same_account && granted.account.id != current.account.id {
            return Err(VaultError::AccountMismatch(granted.account));
        }
        let tokens = self.seal(
            request.workspace_id,
            current.connection,
            None,
            &Tokens {
                access_token: granted.access_token,
                refresh_token: granted.refresh_token,
                access_token_expires_at_ms: granted.access_token_expires_at_ms,
            },
        )?;
        let store::Replaced::Done(row) = store::replace_tokens(
            &self.pool,
            request.workspace_id,
            request.credential_id,
            current.connection,
            None,
            tokens,
            &granted.account,
        )
        .await?
        else {
            return Err(VaultError::NotFound);
        };
        Ok(ReconnectResponse {
            credential_id: row.id,
            account: row.account,
            grant: row.grant,
        })
    }
}

/// The return address is the API's; the provider checks it against the one registered with the client.
pub(super) fn check_redirect(redirect_uri: &str) -> Result<(), VaultError> {
    let valid = (redirect_uri.starts_with("https://") || redirect_uri.starts_with("http://"))
        && redirect_uri.len() <= MAX_FIELD_BYTES;
    if !valid {
        return Err(VaultError::InvalidRequest(
            "redirect_uri is not an http or https address".to_string(),
        ));
    }
    Ok(())
}
