//! The bodies of the internal HTTP API. A token travels only inside `Secret`, whose `Debug` never prints it.

use std::fmt;

use serde::{Deserialize, Deserializer, Serialize};

use crate::ids::{ConnectionId, CredentialId, WorkspaceId};

/// A token. It can be read from a request and written to the one response that hands it out, and nothing else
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    Notion,
    GoogleDrive,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialStatus {
    Active,
    /// The provider stopped accepting the tokens; the Owner reconnects, which replaces them.
    Invalid,
}

/// The account at the provider that granted the tokens.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectedAccount {
    pub id: String,
    pub name: Option<String>,
    pub email: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tokens {
    pub access_token: Secret,
    pub refresh_token: Option<Secret>,
    /// Absent when the provider's access token does not expire.
    pub access_token_expires_at_ms: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StoreCredentialRequest {
    pub workspace_id: WorkspaceId,
    pub connection_id: ConnectionId,
    pub provider: Provider,
    pub tokens: Tokens,
    pub account: ConnectedAccount,
}

#[derive(Debug, Serialize)]
pub struct StoreCredentialResponse {
    pub credential_id: CredentialId,
}

/// One credential, inside the workspace of the request.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CredentialRequest {
    pub workspace_id: WorkspaceId,
    pub credential_id: CredentialId,
}

/// The reconnection: new tokens, and the account that granted them.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReplaceTokensRequest {
    pub workspace_id: WorkspaceId,
    pub credential_id: CredentialId,
    pub tokens: Tokens,
    pub account: ConnectedAccount,
}

/// Everything about a credential but its tokens.
#[derive(Debug, Serialize)]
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
}

#[derive(Debug, Serialize)]
pub struct AccessTokenResponse {
    pub access_token: Secret,
    pub access_token_expires_at_ms: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct RetireCredentialResponse {
    pub credential_id: CredentialId,
    pub retired_at_ms: i64,
}

#[derive(Debug, Serialize)]
pub struct HealthResponse {
    pub status: String,
}

/// The closed list of error codes (ADR-0011).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    InvalidRequest,
    Unauthorized,
    Forbidden,
    CredentialNotFound,
    CredentialExists,
    CredentialInvalid,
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
            Self::NotFound => "not_found",
            Self::Internal => "internal",
        }
    }
}

/// RFC 9457.
#[derive(Debug, Serialize)]
pub struct Problem {
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub status: u16,
    pub code: ErrorCode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}
