// Derived from the Dust core: front/lib/resources/remote_mcp_servers_resource.ts front/lib/api/oauth/providers/mcp.ts core/src/oauth/providers/mcp.rs, commit d875b06de1f2a7363c913e5f72f34aac367aaa34.
// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to Cargo.toml.

//! OAuth with a remote MCP server (#621, #619), by direct HTTP calls through the SSRF guard (`egress`): the discovery
//! of its authorization server (RFC 9728, then RFC 8414), the dynamic registration of a client (RFC 7591), PKCE S256
//! (RFC 7636) and the address where the Owner authorizes, with the resource (RFC 8707). As in Dust's
//! `discoverOAuthMetadata`: a server without resource metadata is its own authorization server, a public client is
//! preferred, and otherwise the first secret method the server lists. The exchange and the renewal (#628) are those of
//! Dust's MCP provider: the client in Basic authentication or in the form, and `invalid_grant` as a revoked grant. No error of this module carries an answer of the
//! server, a secret or an address.

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chacha20poly1305::aead::OsRng;
use chacha20poly1305::aead::rand_core::RngCore;
use reqwest::Url;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use sha2::{Digest, Sha256};

use crate::contract::{Secret, TokenEndpointAuthMethod};
use crate::egress::{Egress, Refused};
use crate::oauth::{OAuthError, Refreshed};

/// The longest a call to a server may take.
const SERVER_TIMEOUT: Duration = Duration::from_secs(10);
/// Metadata and a registration are a few hundred bytes; a server that sends more is not read further.
const MAX_ANSWER_BYTES: usize = 64 * 1024;
/// A client id is an identifier, kept and sent in every address; a longer one is not kept.
const MAX_CLIENT_ID_BYTES: usize = 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum McpOAuthError {
    /// An address the guard refuses.
    AddressRefused,
    /// No registration endpoint, or the server refused the registration.
    RegistrationUnavailable,
    /// No answer, or one that is not what the RFCs say: the reason, never the answer.
    Unavailable(&'static str),
}

impl From<Refused> for McpOAuthError {
    fn from(_: Refused) -> Self {
        Self::AddressRefused
    }
}

/// RFC 9728.
#[derive(Deserialize)]
struct ResourceMetadata {
    resource: String,
    #[serde(default)]
    authorization_servers: Vec<String>,
    #[serde(default)]
    scopes_supported: Vec<String>,
}

/// RFC 8414.
#[derive(Deserialize)]
struct ServerMetadata {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    registration_endpoint: Option<String>,
    #[serde(default)]
    code_challenge_methods_supported: Vec<String>,
    #[serde(default)]
    token_endpoint_auth_methods_supported: Vec<String>,
}

/// What the discovery found: where to authorize and for what.
pub struct Discovered {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub resource: String,
    /// The scopes the server supports, as one `scope` parameter; `None` when it names none.
    pub scope: Option<String>,
    registration_endpoint: Option<String>,
    auth_methods: Vec<String>,
}

/// A client the authorization server registered.
pub struct Registered {
    pub client_id: String,
    pub client_secret: Option<Secret>,
    pub auth_method: TokenEndpointAuthMethod,
}

#[derive(Deserialize)]
struct RegistrationAnswer {
    client_id: String,
    client_secret: Option<Secret>,
    token_endpoint_auth_method: Option<TokenEndpointAuthMethod>,
}

pub struct McpOAuth {
    egress: Egress,
}

impl McpOAuth {
    pub fn new(allowed_hosts: Vec<String>) -> Self {
        Self {
            egress: Egress::new(allowed_hosts, SERVER_TIMEOUT),
        }
    }

    /// The resource's metadata at the first well-known address that has it, then its authorization server's. The
    /// server must support S256, as the MCP specification asks of a client.
    pub async fn discover(&self, server_url: &str) -> Result<Discovered, McpOAuthError> {
        let server = self.egress.check(server_url)?;
        // RFC 9728 §5.1: the address the server's 401 names comes first, then the well-known ones.
        let mut candidates: Vec<Url> = self.metadata_hint(&server).await.into_iter().collect();
        candidates.extend(well_known(&server, "oauth-protected-resource"));
        let resource_metadata: Option<ResourceMetadata> = self.first_found(&candidates).await?;
        let (resource, issuer, scopes) = match resource_metadata {
            Some(metadata) => {
                let (server, resource) = (without_fragment(&server), metadata.resource.trim_end_matches('/'));
                if server != resource && !server.starts_with(&format!("{resource}/")) {
                    return Err(McpOAuthError::Unavailable("the resource metadata is of another server"));
                }
                let issuer = metadata.authorization_servers.into_iter().next();
                (metadata.resource, issuer, metadata.scopes_supported)
            }
            None => (without_fragment(&server), None, Vec::new()),
        };
        let issuer = issuer.unwrap_or_else(|| server.origin().ascii_serialization());
        let issuer_url = self.egress.check(&issuer)?;
        let mut candidates = well_known(&issuer_url, "oauth-authorization-server");
        candidates.extend(well_known(&issuer_url, "openid-configuration"));
        let metadata: ServerMetadata = self
            .first_found(&candidates)
            .await?
            .ok_or(McpOAuthError::Unavailable("the authorization server has no metadata"))?;
        if metadata.issuer.trim_end_matches('/') != issuer.trim_end_matches('/') {
            return Err(McpOAuthError::Unavailable("the metadata is of another issuer"));
        }
        if !metadata
            .code_challenge_methods_supported
            .iter()
            .any(|method| method == "S256")
        {
            return Err(McpOAuthError::Unavailable(
                "the authorization server does not support S256",
            ));
        }
        self.egress.check(&metadata.authorization_endpoint)?;
        self.egress.check(&metadata.token_endpoint)?;
        Ok(Discovered {
            issuer,
            authorization_endpoint: metadata.authorization_endpoint,
            token_endpoint: metadata.token_endpoint,
            resource,
            scope: (!scopes.is_empty()).then(|| scopes.join(" ")),
            registration_endpoint: metadata.registration_endpoint,
            auth_methods: metadata.token_endpoint_auth_methods_supported,
        })
    }

    /// Registers the vault as a client that comes back to `redirect_uri`: public when the server takes it, or else with
    /// the first secret method the server lists, which is the one it most likely implements.
    pub async fn register(&self, discovered: &Discovered, redirect_uri: &str) -> Result<Registered, McpOAuthError> {
        let endpoint = discovered
            .registration_endpoint
            .as_deref()
            .ok_or(McpOAuthError::RegistrationUnavailable)?;
        let url = self.egress.check(endpoint)?;
        let supported = &discovered.auth_methods;
        let method = if supported.iter().any(|method| method == "none") {
            "none"
        } else {
            supported
                .iter()
                .map(String::as_str)
                .find(|method| matches!(*method, "client_secret_basic" | "client_secret_post"))
                .unwrap_or("client_secret_basic")
        };
        let body = serde_json::json!({
            "client_name": "Ágora",
            "redirect_uris": [redirect_uri],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": method,
        });
        let client = self.egress.client_for(&url).await?;
        let response = client
            .post(url)
            .json(&body)
            .send()
            .await
            .map_err(|_| McpOAuthError::Unavailable("the registration endpoint did not answer"))?;
        if response.status().is_client_error() {
            return Err(McpOAuthError::RegistrationUnavailable);
        }
        let answer: RegistrationAnswer = json(response).await?;
        if answer.client_id.is_empty() || answer.client_id.len() > MAX_CLIENT_ID_BYTES {
            return Err(McpOAuthError::Unavailable(
                "the registered client id is empty or too long",
            ));
        }
        let requested = match method {
            "none" => TokenEndpointAuthMethod::None,
            "client_secret_post" => TokenEndpointAuthMethod::ClientSecretPost,
            _ => TokenEndpointAuthMethod::ClientSecretBasic,
        };
        Ok(Registered {
            client_id: answer.client_id,
            client_secret: answer.client_secret,
            auth_method: answer.token_endpoint_auth_method.unwrap_or(requested),
        })
    }

    /// The `resource_metadata` of the server's `WWW-Authenticate`, asked without a token. A server that does not answer
    /// with one, or with an address the guard refuses, leaves the discovery to the well-known addresses.
    async fn metadata_hint(&self, server: &Url) -> Option<Url> {
        let client = self.egress.client_for(server).await.ok()?;
        let response = client
            .get(server.clone())
            .header(reqwest::header::ACCEPT, "application/json, text/event-stream")
            .send()
            .await
            .ok()?;
        let challenge = response
            .headers()
            .get(reqwest::header::WWW_AUTHENTICATE)?
            .to_str()
            .ok()?;
        let (_, rest) = challenge.split_once("resource_metadata=\"")?;
        let (address, _) = rest.split_once('"')?;
        self.egress.check(address).ok()
    }

    /// The JSON at the first address that has it; `None` when none does. RFC 9728 §3.1: a 404, or a 401, 403 or 405 of
    /// a server that does not serve the address, moves on to the next one.
    async fn first_found<T: DeserializeOwned>(&self, candidates: &[Url]) -> Result<Option<T>, McpOAuthError> {
        for url in candidates {
            let client = self.egress.client_for(url).await?;
            let response = client
                .get(url.clone())
                .header(reqwest::header::ACCEPT, "application/json")
                .send()
                .await
                .map_err(|_| McpOAuthError::Unavailable("the server did not answer"))?;
            if matches!(response.status().as_u16(), 401 | 403 | 404 | 405) {
                continue;
            }
            return json(response).await.map(Some);
        }
        Ok(None)
    }
}

/// Where a call for tokens goes, and what they are for (RFC 8707).
pub struct Target<'a> {
    pub token_endpoint: &'a str,
    pub resource: &'a str,
}

/// A client as the token endpoint knows it, its secret opened.
pub struct TokenClient {
    pub client_id: String,
    pub client_secret: Option<Secret>,
    pub auth_method: TokenEndpointAuthMethod,
}

#[derive(Deserialize)]
struct TokenAnswer {
    access_token: Secret,
    refresh_token: Option<Secret>,
    expires_in: Option<i64>,
    resource: Option<String>,
    aud: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct ErrorAnswer {
    error: Option<String>,
}

impl McpOAuth {
    /// Exchanges the code with the verifier of its authorization (RFC 7636) for tokens of `resource` (#628).
    pub async fn exchange(
        &self,
        target: &Target<'_>,
        client: &TokenClient,
        code: &Secret,
        verifier: &Secret,
        redirect_uri: &str,
        now_ms: i64,
    ) -> Result<Refreshed, OAuthError> {
        let grant = [
            ("grant_type", "authorization_code"),
            ("code", code.expose()),
            ("redirect_uri", redirect_uri),
            ("code_verifier", verifier.expose()),
        ];
        self.token(target, client, &grant, now_ms).await
    }

    pub async fn refresh(
        &self,
        target: &Target<'_>,
        client: &TokenClient,
        refresh_token: &Secret,
        now_ms: i64,
    ) -> Result<Refreshed, OAuthError> {
        let grant = [
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token.expose()),
        ];
        self.token(target, client, &grant, now_ms).await
    }

    /// A call to the token endpoint through the guard, with the resource (RFC 8707) and the client as it registered:
    /// public in the form, or with its secret in Basic authentication or in the form.
    async fn token(
        &self,
        target: &Target<'_>,
        client: &TokenClient,
        grant: &[(&str, &str)],
        now_ms: i64,
    ) -> Result<Refreshed, OAuthError> {
        let refused = |_| OAuthError::Unavailable("the token endpoint's address is refused");
        let url = self.egress.check(target.token_endpoint).map_err(refused)?;
        let http = self.egress.client_for(&url).await.map_err(refused)?;
        let mut form = grant.to_vec();
        form.push(("resource", target.resource));
        let request = http.post(url).header(reqwest::header::ACCEPT, "application/json");
        let secret = client.client_secret.as_ref().map(Secret::expose);
        let request = match client.auth_method {
            // RFC 6749 §2.3.1: the id and the secret are form-urlencoded before they go in Basic authentication.
            TokenEndpointAuthMethod::ClientSecretBasic => {
                request.basic_auth(form_encode(&client.client_id), secret.map(form_encode))
            }
            TokenEndpointAuthMethod::None | TokenEndpointAuthMethod::ClientSecretPost => {
                form.push(("client_id", &client.client_id));
                form.extend(secret.map(|secret| ("client_secret", secret)));
                request
            }
        };
        let response = request
            .form(&form)
            .send()
            .await
            .map_err(|_| OAuthError::Unavailable("the token endpoint did not answer"))?;
        let status = response.status();
        let body = read_capped(response)
            .await
            .map_err(|_| OAuthError::Unavailable("the token endpoint's answer was cut or too large"))?;
        if status.is_client_error() {
            let error = serde_json::from_slice::<ErrorAnswer>(&body)
                .ok()
                .and_then(|answer| answer.error);
            return Err(OAuthError::Refused {
                invalid_grant: error.as_deref() == Some("invalid_grant"),
            });
        }
        if !status.is_success() {
            return Err(OAuthError::Unavailable(
                "the token endpoint answered with an error of its own",
            ));
        }
        let answer: TokenAnswer = serde_json::from_slice(&body)
            .map_err(|_| OAuthError::Unavailable("the token endpoint's answer is not what OAuth says"))?;
        if !is_for(target.resource, &answer) {
            return Err(OAuthError::Refused { invalid_grant: false });
        }
        Ok(Refreshed {
            access_token_expires_at_ms: answer
                .expires_in
                .map(|seconds| now_ms.saturating_add(seconds.saturating_mul(1000))),
            access_token: answer.access_token,
            refresh_token: answer.refresh_token,
        })
    }
}

/// `application/x-www-form-urlencoded`: letters, digits and `*-._` as they are, a space as `+`, any other byte as `%XX`.
fn form_encode(text: &str) -> String {
    text.bytes()
        .map(|byte| match byte {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'*' | b'-' | b'.' | b'_' => char::from(byte).to_string(),
            b' ' => "+".to_string(),
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

/// ADR-0077 (#628): a token is only for the resource that asked for it. Where the answer names its audience (its
/// `resource` or `aud`) or the token is a JWT (its `aud`), each of them names the resource, and a JWT without an `aud`
/// is refused. An opaque token whose answer names none is taken: the MCP server checks its own audience.
fn is_for(resource: &str, answer: &TokenAnswer) -> bool {
    let resource = resource.trim_end_matches('/');
    let names = |audiences: Vec<String>| audiences.iter().any(|name| name.trim_end_matches('/') == resource);
    let mut said: Vec<Vec<String>> = Vec::new();
    said.extend(answer.resource.clone().map(|named| vec![named]));
    said.extend(answer.aud.as_ref().map(audiences));
    if let Some(claims) = jwt_claims(answer.access_token.expose()) {
        said.push(audiences(claims.get("aud").unwrap_or(&serde_json::Value::Null)));
    }
    said.into_iter().all(names)
}

/// An `aud` as RFC 7519 writes it: one string or a list of them.
fn audiences(value: &serde_json::Value) -> Vec<String> {
    match value {
        serde_json::Value::String(audience) => vec![audience.clone()],
        serde_json::Value::Array(list) => list.iter().filter_map(|item| item.as_str().map(String::from)).collect(),
        _ => Vec::new(),
    }
}

/// The claims of a token written as a JWT (three base64url parts, the second a JSON object); `None` for an opaque one.
fn jwt_claims(token: &str) -> Option<serde_json::Map<String, serde_json::Value>> {
    let parts: Vec<&str> = token.split('.').collect();
    let [_, payload, _] = parts.as_slice() else {
        return None;
    };
    let decoded = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    serde_json::from_slice(&decoded).ok()
}

/// The answer as `T`, read in pieces up to `MAX_ANSWER_BYTES`, so a server cannot make the vault hold any amount.
async fn json<T: DeserializeOwned>(response: reqwest::Response) -> Result<T, McpOAuthError> {
    if !response.status().is_success() {
        return Err(McpOAuthError::Unavailable("the server answered with an error"));
    }
    let body = read_capped(response).await?;
    serde_json::from_slice(&body).map_err(|_| McpOAuthError::Unavailable("the answer is not what the RFCs say"))
}

async fn read_capped(mut response: reqwest::Response) -> Result<Vec<u8>, McpOAuthError> {
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| McpOAuthError::Unavailable("the answer was cut"))?
    {
        if body.len() + chunk.len() > MAX_ANSWER_BYTES {
            return Err(McpOAuthError::Unavailable("the answer is too large"));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// The well-known addresses of `name` for `url` (RFC 8414 §3.1, RFC 9728 §3.1): inserted between the host and the path,
/// then at the root; for an issuer with a path, also appended to it, as OpenID Connect Discovery does.
fn well_known(url: &Url, name: &str) -> Vec<Url> {
    let origin = url.origin().ascii_serialization();
    let path = url.path().trim_end_matches('/');
    let mut addresses = vec![format!("{origin}/.well-known/{name}{path}")];
    if !path.is_empty() {
        addresses.push(format!("{origin}/.well-known/{name}"));
        if name == "openid-configuration" {
            addresses.push(format!("{origin}{path}/.well-known/{name}"));
        }
    }
    addresses
        .iter()
        .filter_map(|address| Url::parse(address).ok())
        .collect()
}

fn without_fragment(url: &Url) -> String {
    let mut url = url.clone();
    url.set_fragment(None);
    url.to_string().trim_end_matches('/').to_string()
}

/// A PKCE verifier of 32 random bytes and its S256 challenge.
pub struct Pkce {
    pub verifier: Secret,
    pub challenge: String,
}

pub fn pkce() -> Pkce {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let verifier = URL_SAFE_NO_PAD.encode(bytes);
    let challenge = challenge_of(&verifier);
    Pkce {
        verifier: Secret::new(verifier),
        challenge,
    }
}

fn challenge_of(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// What the address where the Owner authorizes carries.
pub struct Authorization<'a> {
    pub client_id: &'a str,
    pub redirect_uri: &'a str,
    pub state: &'a str,
    pub challenge: &'a str,
    pub resource: &'a str,
    pub scope: Option<&'a str>,
}

pub fn authorization_url(endpoint: &str, authorization: &Authorization<'_>) -> Result<String, McpOAuthError> {
    let mut params = vec![
        ("response_type", "code"),
        ("client_id", authorization.client_id),
        ("redirect_uri", authorization.redirect_uri),
        ("state", authorization.state),
        ("code_challenge", authorization.challenge),
        ("code_challenge_method", "S256"),
        ("resource", authorization.resource),
    ];
    if let Some(scope) = authorization.scope {
        params.push(("scope", scope));
    }
    Url::parse_with_params(endpoint, &params)
        .map(String::from)
        .map_err(|_| McpOAuthError::Unavailable("the authorization endpoint is not an address"))
}

#[cfg(test)]
mod tests {
    use super::*;

    // fails if: the challenge is not the base64url SHA-256 of the verifier (RFC 7636, appendix B), or a verifier repeats
    #[test]
    fn the_challenge_is_the_s256_of_a_fresh_verifier() {
        assert_eq!(
            challenge_of("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        let (first, second) = (pkce(), pkce());
        assert_eq!(first.verifier.expose().len(), 43);
        assert_ne!(first.verifier, second.verifier);
        assert_eq!(first.challenge, challenge_of(first.verifier.expose()));
    }

    // fails if: the well-known address loses the path of a server, or the root is not tried after it
    #[test]
    fn the_well_known_address_goes_between_the_host_and_the_path() {
        let url = Url::parse("https://mcp.example.com/team/mcp").unwrap();
        let addresses: Vec<String> = well_known(&url, "oauth-protected-resource")
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(
            addresses,
            vec![
                "https://mcp.example.com/.well-known/oauth-protected-resource/team/mcp",
                "https://mcp.example.com/.well-known/oauth-protected-resource",
            ]
        );
    }
}
