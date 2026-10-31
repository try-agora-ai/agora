//! The end of an authorization at a remote MCP server (#628, ADR-0077): the code exchanged with the verifier, the
//! resource and the client the authorization started with, and kept as the Connection's credential with what renews
//! it. The verifier and the tokens never leave the vault; the API gets the credential's id.

use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::oauth_flow::check_redirect;
use super::{Vault, VaultError, check_account, now_ms};
use crate::cipher::{Context, Field};
use crate::contract::{ConnectResponse, ConnectedAccount, McpConnectRequest, Secret, TokenEndpointAuthMethod, Tokens};
use crate::ids::{ConnectionId, WorkspaceId};
use crate::mcp_oauth::{Target, TokenClient};
use crate::mcp_store;
use crate::store::{self, McpGrant, NewCredential};

impl Vault {
    pub async fn mcp_connect(&self, request: McpConnectRequest) -> Result<ConnectResponse, VaultError> {
        check_redirect(&request.redirect_uri)?;
        let workspace = request.workspace_id;
        let state_sha256 = Sha256::digest(request.state.expose().as_bytes());
        let pending = mcp_store::take_authorization(&self.pool, workspace, &state_sha256)
            .await?
            .filter(|pending| {
                pending.fresh
                    && pending.connection_id == request.connection_id.uuid()
                    && pending.redirect_uri == request.redirect_uri
                    // #673: a person's authorization ends only as that person's, and the workspace's as the workspace's.
                    && pending.user_id == request.user_id.map(|person| person.uuid())
            })
            .ok_or(VaultError::AuthorizationNotFound)?;
        // #673 (ADR-0077): a person's account lives under the workspace's connection; once that is retired, an
        // authorization of theirs started before ends with nothing.
        if request.user_id.is_some() && !self.workspace_connected(workspace, request.connection_id).await? {
            return Err(VaultError::AuthorizationNotFound);
        }
        let context = Context {
            workspace,
            connection: request.connection_id,
            person: request.user_id,
            field: Field::CodeVerifier,
        };
        let verifier = self
            .cipher
            .open(pending.key_version, &pending.encrypted_code_verifier, &context)
            .map(Secret::new)
            .map_err(VaultError::Seal)?;
        let client = self
            .token_client(&mut *self.pool.acquire().await?, workspace, pending.oauth_client_id)
            .await?;
        let granted = self
            .mcp_oauth
            .exchange(
                &Target {
                    token_endpoint: &pending.token_endpoint,
                    resource: &pending.resource,
                },
                &client,
                &request.code,
                &verifier,
                &request.redirect_uri,
                now_ms(),
            )
            .await?;
        // An MCP server has no standard address that says who authorized; the account is the server's resource.
        let account = ConnectedAccount {
            id: pending.resource.clone(),
            name: None,
            email: None,
        };
        check_account(&account)?;
        let tokens = self.seal(
            workspace,
            request.connection_id,
            request.user_id,
            &Tokens {
                access_token: granted.access_token,
                refresh_token: granted.refresh_token,
                access_token_expires_at_ms: granted.access_token_expires_at_ms,
            },
        )?;
        let grant = McpGrant {
            client: pending.oauth_client_id,
            resource: pending.resource,
            token_endpoint: pending.token_endpoint,
        };
        let credential_id = store::insert_credential(
            &self.pool,
            NewCredential {
                workspace,
                connection: request.connection_id,
                provider: crate::contract::Provider::Mcp,
                tokens,
                account: &account,
                oauth: Some(&grant),
                person: request.user_id,
                scope: pending.scope.as_deref(),
            },
        )
        .await?
        .ok_or(VaultError::Exists)?;
        // The workspace's connection retired while the server answered: its retirement did not see this account, so it
        // goes now, as that retirement would have taken it.
        if let Some(person) = request.user_id
            && !self.workspace_connected(workspace, request.connection_id).await?
        {
            store::retire_credential(&self.pool, workspace, credential_id, Some(person)).await?;
            return Err(VaultError::AuthorizationNotFound);
        }
        Ok(ConnectResponse { credential_id, account })
    }

    /// Whether the Connection's workspace connection, without a person, is still in use.
    async fn workspace_connected(&self, workspace: WorkspaceId, connection: ConnectionId) -> Result<bool, VaultError> {
        Ok(store::find_credential_of_connection(&self.pool, workspace, connection)
            .await?
            .is_some())
    }

    /// The client of an authorization or a credential, its secret opened, for a call to the token endpoint.
    pub(super) async fn token_client(
        &self,
        executor: &mut sqlx::PgConnection,
        workspace: WorkspaceId,
        id: Uuid,
    ) -> Result<TokenClient, VaultError> {
        let stored = mcp_store::find_client_by_id(executor, workspace, id)
            .await?
            .ok_or(VaultError::NotFound)?;
        let client_secret = match (stored.encrypted_client_secret, stored.key_version) {
            (Some(sealed), Some(version)) => {
                // The client's row stands for the Connection in the associated data (see `cipher::Context`).
                let context = Context {
                    workspace,
                    connection: ConnectionId::from_uuid(id),
                    person: None,
                    field: Field::ClientSecret,
                };
                Some(Secret::new(
                    self.cipher.open(version, &sealed, &context).map_err(VaultError::Seal)?,
                ))
            }
            _ => None,
        };
        let auth_method = match stored.token_endpoint_auth_method.as_str() {
            "none" => TokenEndpointAuthMethod::None,
            "client_secret_post" => TokenEndpointAuthMethod::ClientSecretPost,
            _ => TokenEndpointAuthMethod::ClientSecretBasic,
        };
        Ok(TokenClient {
            client_id: stored.client_id,
            client_secret,
            auth_method,
        })
    }
}
