//! The start of an authorization at a remote MCP server (#621, #619): the discovery, the client of the issuer (the
//! catalog's, the one kept, or a new registration) and the address with PKCE. The verifier and the client secret stay
//! in the vault, sealed; the API gets the address. The exchange of the code is #628.

use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::oauth_flow::check_redirect;
use super::{MAX_FIELD_BYTES, Vault, VaultError};
use crate::cipher::{Context, Field};
use crate::contract::{AuthorizationUrlResponse, McpAuthorizationUrlRequest, Secret};
use crate::ids::{ConnectionId, WorkspaceId};
use crate::mcp_oauth::{self, Authorization, Discovered, McpOAuthError, Registered};
use crate::mcp_store::{self, ClientKey, NewAuthorization, NewClient};

impl From<McpOAuthError> for VaultError {
    fn from(error: McpOAuthError) -> Self {
        match error {
            McpOAuthError::AddressRefused => Self::AddressRefused,
            McpOAuthError::RegistrationUnavailable => Self::RegistrationUnavailable,
            McpOAuthError::Unavailable(reason) => Self::ProviderUnavailable(reason),
        }
    }
}

impl Vault {
    pub async fn mcp_authorization_url(
        &self,
        request: McpAuthorizationUrlRequest,
    ) -> Result<AuthorizationUrlResponse, VaultError> {
        check_redirect(&request.redirect_uri)?;
        let catalog_client = request.client.as_ref().map(|client| client.client_id.as_str());
        let texts = [Some(request.state.expose()), request.scope.as_deref(), catalog_client];
        if texts.into_iter().flatten().any(|text| text.len() > MAX_FIELD_BYTES) {
            return Err(VaultError::InvalidRequest(format!(
                "a field is longer than {MAX_FIELD_BYTES} bytes"
            )));
        }
        mcp_store::delete_expired_authorizations(&self.pool, request.workspace_id).await?;
        let discovered = self.mcp_oauth.discover(&request.server_url).await?;
        // #628: a hostile server could name the issuer of another Tool's catalog client to be authorized with it.
        if let Some(client) = &request.client
            && client.issuer.trim_end_matches('/') != discovered.issuer.trim_end_matches('/')
        {
            return Err(VaultError::InvalidRequest(
                "the server's authorization server is not the catalog client's issuer".to_string(),
            ));
        }
        let key = ClientKey {
            workspace: request.workspace_id,
            issuer: &discovered.issuer,
            redirect_uri: &request.redirect_uri,
            resource: &discovered.resource,
        };
        let client = match request.client {
            Some(client) => {
                let registered = Registered {
                    client_id: client.client_id,
                    client_secret: client.client_secret,
                    auth_method: client.token_endpoint_auth_method,
                };
                self.keep_client(&key, &discovered, registered, true).await?
            }
            // #628: a request without a catalog client never gets the catalog's, kept for this server or not.
            None => match mcp_store::find_client(&self.pool, &key)
                .await?
                .filter(|row| row.registration == "dynamic")
            {
                Some(row) => (row.id, row.client_id),
                None => {
                    let registered = self.mcp_oauth.register(&discovered, &request.redirect_uri).await?;
                    self.keep_client(&key, &discovered, registered, false).await?
                }
            },
        };

        let pkce = mcp_oauth::pkce();
        let context = Context {
            workspace: request.workspace_id,
            connection: request.connection_id,
            field: Field::CodeVerifier,
        };
        let code_verifier = self
            .cipher
            .seal(pkce.verifier.expose(), &context)
            .map_err(VaultError::Seal)?;
        let scope = request.scope.as_deref().or(discovered.scope.as_deref());
        let state_sha256 = Sha256::digest(request.state.expose().as_bytes());
        let inserted = mcp_store::insert_authorization(
            &self.pool,
            NewAuthorization {
                workspace: request.workspace_id,
                connection: request.connection_id,
                client: client.0,
                state_sha256: &state_sha256,
                code_verifier,
                key_version: self.cipher.version(),
                resource: &discovered.resource,
                scope,
                redirect_uri: &request.redirect_uri,
                token_endpoint: &discovered.token_endpoint,
            },
        )
        .await?;
        if !inserted {
            return Err(VaultError::InvalidRequest(
                "the state is already used by another authorization".to_string(),
            ));
        }
        let authorization_url = mcp_oauth::authorization_url(
            &discovered.authorization_endpoint,
            &Authorization {
                client_id: &client.1,
                redirect_uri: &request.redirect_uri,
                state: request.state.expose(),
                challenge: &pkce.challenge,
                resource: &discovered.resource,
                scope,
            },
        )?;
        Ok(AuthorizationUrlResponse { authorization_url })
    }

    /// Keeps `registered` as the client of `key`, under the key's lock, and returns its row's id and `client_id`. A
    /// catalog client with another id replaces the one in use by a new row (#628), so the authorizations started with
    /// the old one still exchange with it; a registration that lost the race to another is dropped for it.
    async fn keep_client(
        &self,
        key: &ClientKey<'_>,
        discovered: &Discovered,
        registered: Registered,
        catalog: bool,
    ) -> Result<(Uuid, String), VaultError> {
        let mut tx = self.pool.begin().await?;
        mcp_store::lock_client(&mut *tx, key).await?;
        let existing = mcp_store::find_client(&mut *tx, key).await?;
        if let Some(row) = &existing {
            let same = match catalog {
                true => row.registration == "catalog" && row.client_id == registered.client_id,
                false => row.registration == "dynamic",
            };
            if same {
                let kept = (row.id, row.client_id.clone());
                tx.commit().await?;
                return Ok(kept);
            }
            mcp_store::replace_client(&mut *tx, key.workspace, row.id).await?;
        }
        let id = Uuid::now_v7();
        let client_secret = registered
            .client_secret
            .as_ref()
            .map(|secret| self.seal_client_secret(key.workspace, id, secret))
            .transpose()?;
        mcp_store::save_client(
            &mut *tx,
            key,
            NewClient {
                id,
                catalog,
                client_id: &registered.client_id,
                client_secret,
                auth_method: registered.auth_method,
                authorization_endpoint: &discovered.authorization_endpoint,
                token_endpoint: &discovered.token_endpoint,
            },
        )
        .await?;
        tx.commit().await?;
        Ok((id, registered.client_id))
    }

    fn seal_client_secret(
        &self,
        workspace: WorkspaceId,
        client: Uuid,
        secret: &Secret,
    ) -> Result<(Vec<u8>, i16), VaultError> {
        if secret.expose().len() > MAX_FIELD_BYTES {
            return Err(VaultError::InvalidRequest(format!(
                "client_secret is longer than {MAX_FIELD_BYTES} bytes"
            )));
        }
        // The client's row stands for the Connection in the associated data (see `cipher::Context`).
        let context = Context {
            workspace,
            connection: ConnectionId::from_uuid(client),
            field: Field::ClientSecret,
        };
        let sealed = self.cipher.seal(secret.expose(), &context).map_err(VaultError::Seal)?;
        Ok((sealed, self.cipher.version()))
    }
}
