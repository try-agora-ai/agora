//! The bodies of the internal HTTP API. A token travels only inside `Secret`, whose `Debug` never prints it. The
//! TypeScript side does not write these by hand: `bun run core:schemas` prints their JSON Schema
//! (`credentials-schemas`) and turns it into Zod in packages/contracts (ADR-0002, ADR-0043). `bun run verify` fails
//! while this file differs from the one the schemas were made from.

use std::borrow::Cow;
use std::fmt;

use schemars::{JsonSchema, Schema, SchemaGenerator, json_schema};
use serde::{Deserialize, Deserializer, Serialize};

use crate::ids::{ConnectionId, CredentialId, DeviceAuthorizationId, UserId, WorkspaceId};

/// A token, a code or a state. It can be read from a request and written to the one response that hands it out, and nothing else
/// prints it.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: String) -> Self {
        Self(value)
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Secret(..)")
    }
}

/// A string that is not empty: the schema says what the deserializer checks.
impl JsonSchema for Secret {
    fn schema_name() -> Cow<'static, str> {
        Cow::Borrowed("Secret")
    }

    fn json_schema(_: &mut SchemaGenerator) -> Schema {
        json_schema!({ "type": "string", "minLength": 1 })
    }
}

/// Without quoting the value in the error, as serde would for a string that is not what it expected.
impl<'de> Deserialize<'de> for Secret {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        if value.is_empty() {
            return Err(serde::de::Error::custom("a token is not empty"));
        }
        Ok(Self(value))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    Notion,
    GoogleDrive,
    // #382: the token of a Tool's Connection to a remote MCP server, kept alone: no refresh token, no end, no OAuth of
    // the vault's. A plain comment, so the schema stays a plain enum.
    Mcp,
    // #1165 (ADR-0133): a workspace's ChatGPT subscription, connected by device code; only the Run Worker reads its
    // access token.
    OpenaiCodex,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CredentialStatus {
    Active,
    // The provider stopped accepting the tokens; the Owner reconnects, which replaces them. A plain comment, so the
    // schema stays a plain enum.
    Invalid,
}

/// The account at the provider that granted the tokens.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ConnectedAccount {
    pub id: String,
    pub name: Option<String>,
    pub email: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Tokens {
    pub access_token: Secret,
    pub refresh_token: Option<Secret>,
    /// Absent when the provider's access token does not expire.
    pub access_token_expires_at_ms: Option<i64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct StoreCredentialRequest {
    pub workspace_id: WorkspaceId,
    pub connection_id: ConnectionId,
    pub provider: Provider,
    pub tokens: Tokens,
    pub account: ConnectedAccount,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct StoreCredentialResponse {
    pub credential_id: CredentialId,
}

/// One credential, inside the workspace of the request.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CredentialRequest {
    pub workspace_id: WorkspaceId,
    pub credential_id: CredentialId,
    /// #673: the member whose personal credential it is; absent for the workspace's. A credential of another person,
    /// or the workspace's asked as a person's, is not found.
    #[serde(default)]
    pub user_id: Option<UserId>,
}

/// The reconnection: new tokens, and the account that granted them.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ReplaceTokensRequest {
    pub workspace_id: WorkspaceId,
    pub credential_id: CredentialId,
    /// #382: the grant the caller saw. The tokens go in only while the credential still holds it, so a replacement that
    /// arrives after a newer one, late behind the caller's deadline, is refused with `credential_superseded`.
    pub grant: i64,
    pub tokens: Tokens,
    pub account: ConnectedAccount,
}

/// Everything about a credential but its tokens.
#[derive(Debug, Serialize, JsonSchema)]
pub struct CredentialMetadata {
    pub credential_id: CredentialId,
    pub connection_id: ConnectionId,
    pub provider: Provider,
    pub status: CredentialStatus,
    pub account: ConnectedAccount,
    pub has_refresh_token: bool,
    pub access_token_expires_at_ms: Option<i64>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    /// The authorization the tokens came from (#255): the one a replacement names next (#382).
    pub grant: i64,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct AccessTokenResponse {
    pub access_token: Secret,
    pub access_token_expires_at_ms: Option<i64>,
    /// The authorization the token came from (#384): the one a refusal of it marks, as a renewal keeps it.
    pub grant: i64,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct RetireCredentialResponse {
    pub credential_id: CredentialId,
    pub retired_at_ms: i64,
}

/// The provider's address where an Owner authorizes (#247). The API keeps the state; the vault only puts it in.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct AuthorizationUrlRequest {
    pub provider: Provider,
    pub state: Secret,
    pub redirect_uri: String,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct AuthorizationUrlResponse {
    pub authorization_url: String,
}

/// How a client authenticates at the token endpoint (RFC 7591).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TokenEndpointAuthMethod {
    None,
    ClientSecretBasic,
    ClientSecretPost,
}

/// A client the catalog registered with the server's authorization server ahead of time (#621), kept instead of a
/// dynamic registration.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CatalogClient {
    pub client_id: String,
    pub client_secret: Option<Secret>,
    pub token_endpoint_auth_method: TokenEndpointAuthMethod,
    /// The authorization server the client is registered with (#628); another one is refused.
    pub issuer: String,
}

/// The code an MCP server's authorization server gave back for an authorization the vault started (#628): exchanged
/// with its verifier, resource and client, and kept as the credential of the Connection, with its renewal.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct McpConnectRequest {
    pub workspace_id: WorkspaceId,
    pub connection_id: ConnectionId,
    pub state: Secret,
    pub code: Secret,
    pub redirect_uri: String,
    /// #673: the member a personal authorization was started for; absent for the workspace's connection.
    #[serde(default)]
    pub user_id: Option<UserId>,
}

/// #673 (ADR-0077, D3): the address where a member authorizes their own account at a Tool's server, with the client of
/// the workspace's connection of the same Connection, a new PKCE verifier, its resource and its scope. No discovery and
/// no registration: the workspace's connection did them.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct McpPersonalAuthorizationUrlRequest {
    pub workspace_id: WorkspaceId,
    pub connection_id: ConnectionId,
    pub user_id: UserId,
    pub state: Secret,
    pub redirect_uri: String,
}

/// The address where an Owner authorizes the vault at a remote MCP server (#621, #619): the vault discovers the
/// server's authorization server, registers a client with it or keeps the catalog's, and puts in the PKCE challenge
/// of a verifier it keeps, the resource and the state the API keeps. Without `scope`, the scopes the server supports.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct McpAuthorizationUrlRequest {
    pub workspace_id: WorkspaceId,
    pub connection_id: ConnectionId,
    pub server_url: String,
    pub state: Secret,
    pub redirect_uri: String,
    pub scope: Option<String>,
    pub client: Option<CatalogClient>,
}

/// The code the provider gave back, to exchange for tokens kept as the credential of the Connection (#247).
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ConnectRequest {
    pub workspace_id: WorkspaceId,
    pub connection_id: ConnectionId,
    pub provider: Provider,
    pub code: Secret,
    pub redirect_uri: String,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct ConnectResponse {
    pub credential_id: CredentialId,
    pub account: ConnectedAccount,
}

/// The reconnection of a Connection (#255): the code of a new authorization, exchanged for tokens that replace the
/// credential's. With `same_account`, an account other than the credential's is refused and nothing changes: a Notion
/// Connection stays with its workspace.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ReconnectRequest {
    pub workspace_id: WorkspaceId,
    pub credential_id: CredentialId,
    pub provider: Provider,
    pub code: Secret,
    pub redirect_uri: String,
    pub same_account: bool,
}

/// The credential after the reconnection, active again, and the authorization its tokens came from: what the API names
/// to mark it invalid, and how it tells the newer of two reconnections (#255).
#[derive(Debug, Serialize, JsonSchema)]
pub struct ReconnectResponse {
    pub credential_id: CredentialId,
    pub account: ConnectedAccount,
    pub grant: i64,
}

/// The API marks a credential invalid (#255), so its tokens are no longer read until an Owner reconnects: only while it
/// still holds the tokens of `grant`, the reconnection the API refused, renewed or not.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct InvalidateCredentialRequest {
    pub workspace_id: WorkspaceId,
    pub credential_id: CredentialId,
    pub grant: i64,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct InvalidateCredentialResponse {
    pub invalidated: bool,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct HealthResponse {
    pub status: String,
}

/// The closed list of error codes (ADR-0011).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    InvalidRequest,
    Unauthorized,
    Forbidden,
    CredentialNotFound,
    CredentialExists,
    CredentialInvalid,
    // The vault has no client for the provider (#239 creates the apps).
    ProviderNotConfigured,
    // The provider did not take the code: used, expired or of another client.
    CodeRefused,
    // The provider did not answer, or answered with an error of its own.
    ProviderUnavailable,
    // A reconnection asked for the credential's account, and the provider authorized another (#255).
    AccountMismatch,
    // A replacement named a grant the credential no longer holds: a newer one came first (#382).
    CredentialSuperseded,
    // #621: the MCP server, or an address its metadata names, is not a public https address.
    ServerAddressRefused,
    // #621: the authorization server takes no dynamic registration, and the catalog gave no client.
    RegistrationUnavailable,
    // #628: no authorization of the workspace has this state, for this Connection, still in time.
    AuthorizationNotFound,
    NotFound,
    Internal,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvalidRequest => "invalid_request",
            Self::Unauthorized => "unauthorized",
            Self::Forbidden => "forbidden",
            Self::CredentialNotFound => "credential_not_found",
            Self::CredentialExists => "credential_exists",
            Self::CredentialInvalid => "credential_invalid",
            Self::ProviderNotConfigured => "provider_not_configured",
            Self::CodeRefused => "code_refused",
            Self::ProviderUnavailable => "provider_unavailable",
            Self::AccountMismatch => "account_mismatch",
            Self::CredentialSuperseded => "credential_superseded",
            Self::ServerAddressRefused => "server_address_refused",
            Self::RegistrationUnavailable => "registration_unavailable",
            Self::AuthorizationNotFound => "authorization_not_found",
            Self::NotFound => "not_found",
            Self::Internal => "internal",
        }
    }
}

/// RFC 9457.
#[derive(Debug, Serialize, JsonSchema)]
pub struct Problem {
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub status: u16,
    pub code: ErrorCode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// #298: with `account_mismatch`, the account the provider authorized instead, which was refused.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<ConnectedAccount>,
    /// #382: with `credential_superseded`, the grant the credential holds now.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grant: Option<i64>,
}

/// The JSON Schema of every type above, under `$defs` by type name, with the keys in order: the same types always
/// print the same file.
pub fn json_schema() -> serde_json::Value {
    let mut generator = schemars::generate::SchemaSettings::draft2020_12().into_generator();
    generator.subschema_for::<StoreCredentialRequest>();
    generator.subschema_for::<StoreCredentialResponse>();
    generator.subschema_for::<CredentialRequest>();
    generator.subschema_for::<ReplaceTokensRequest>();
    generator.subschema_for::<CredentialMetadata>();
    generator.subschema_for::<AccessTokenResponse>();
    generator.subschema_for::<RetireCredentialResponse>();
    generator.subschema_for::<AuthorizationUrlRequest>();
    generator.subschema_for::<AuthorizationUrlResponse>();
    generator.subschema_for::<McpAuthorizationUrlRequest>();
    generator.subschema_for::<McpConnectRequest>();
    generator.subschema_for::<McpPersonalAuthorizationUrlRequest>();
    generator.subschema_for::<ConnectRequest>();
    generator.subschema_for::<ConnectResponse>();
    generator.subschema_for::<ReconnectRequest>();
    generator.subschema_for::<ReconnectResponse>();
    generator.subschema_for::<InvalidateCredentialRequest>();
    generator.subschema_for::<InvalidateCredentialResponse>();
    generator.subschema_for::<DeviceAuthorizationRequest>();
    generator.subschema_for::<DeviceAuthorizationResponse>();
    generator.subschema_for::<DeviceAuthorizationPollRequest>();
    generator.subschema_for::<DeviceAuthorizationPollResponse>();
    generator.subschema_for::<HealthResponse>();
    generator.subschema_for::<Problem>();
    let definitions = generator.take_definitions(true);
    serde_json::json!({
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$defs": definitions,
    })
}

/// #1165 (ADR-0133): the start of a device code for a subscription of the workspace, kept as the Connection's
/// credential when the person approves it at the provider.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DeviceAuthorizationRequest {
    pub workspace_id: WorkspaceId,
    pub connection_id: ConnectionId,
    pub provider: Provider,
}

/// What the screen shows: where to go, the code to enter there, and until when. The provider's own device id stays in
/// the vault.
#[derive(Debug, Serialize, JsonSchema)]
pub struct DeviceAuthorizationResponse {
    pub authorization_id: DeviceAuthorizationId,
    pub verification_uri: String,
    pub user_code: String,
    /// The least time between two polls, as the provider asked.
    pub interval_seconds: i32,
    pub expires_at_ms: i64,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct DeviceAuthorizationPollRequest {
    pub workspace_id: WorkspaceId,
    pub authorization_id: DeviceAuthorizationId,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DeviceAuthorizationStatus {
    Pending,
    SlowDown,
    Connected,
    Denied,
    Expired,
}

/// `connected` carries the credential and the account; the other statuses carry nothing else.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
pub struct DeviceAuthorizationPollResponse {
    pub status: DeviceAuthorizationStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential_id: Option<CredentialId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<ConnectedAccount>,
}
