//! OAuth 2.0 with Notion and Google (#247), by direct HTTP calls: the authorization address, the exchange of the code
//! and the renewal of the access token. The client secret, the code and the tokens only travel in the bodies of the
//! requests to the provider; no error of this module carries them, nor the provider's answer, nor reqwest's text,
//! which quotes the address.

use std::time::Duration;

use reqwest::Url;
use serde::Deserialize;

use crate::config::{OAuthClient, Providers};
use crate::contract::{ConnectedAccount, Provider, Secret};

/// The longest a call to a provider may take; a renewal holds the credential's lock while it waits.
const PROVIDER_TIMEOUT: Duration = Duration::from_secs(10);
/// What the Connectors need to read the Drive (#2: `drive.readonly`).
const GOOGLE_DRIVE_SCOPE: &str = "https://www.googleapis.com/auth/drive.readonly";

/// What the provider granted for a code.
pub struct Granted {
    pub access_token: Secret,
    pub refresh_token: Option<Secret>,
    pub access_token_expires_at_ms: Option<i64>,
    pub account: ConnectedAccount,
}

/// What the provider gave for a refresh token; without a refresh token when it keeps the one it had.
pub struct Refreshed {
    pub access_token: Secret,
    pub refresh_token: Option<Secret>,
    pub access_token_expires_at_ms: Option<i64>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum OAuthError {
    /// The vault has no client for this provider.
    NotConfigured,
    /// The provider answered 4xx. `invalid_grant` is the code or refresh token it no longer takes (used, expired,
    /// revoked by the person); any other refusal is a problem of the request or of the client.
    Refused { invalid_grant: bool },
    /// No answer, a 5xx or an answer that is not what OAuth says: the reason, never the answer itself.
    Unavailable(&'static str),
}

pub struct OAuth {
    pub(crate) http: reqwest::Client,
    pub(crate) providers: Providers,
}

/// The answer of a token endpoint, with Notion's extra fields about the workspace that authorized.
#[derive(Deserialize)]
struct TokenAnswer {
    access_token: Secret,
    refresh_token: Option<Secret>,
    expires_in: Option<i64>,
    workspace_id: Option<String>,
    workspace_name: Option<String>,
    owner: Option<NotionOwner>,
}

#[derive(Deserialize)]
struct NotionOwner {
    user: Option<NotionUser>,
}

#[derive(Deserialize)]
struct NotionUser {
    person: Option<NotionPerson>,
}

#[derive(Deserialize)]
struct NotionPerson {
    email: Option<String>,
}

/// The Drive API's `about?fields=user`.
#[derive(Deserialize)]
struct GoogleAbout {
    user: GoogleUser,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleUser {
    permission_id: String,
    display_name: Option<String>,
    email_address: Option<String>,
}

#[derive(Deserialize)]
struct ErrorAnswer {
    error: Option<String>,
}

impl OAuth {
    pub fn new(providers: Providers) -> Result<Self, reqwest::Error> {
        let http = reqwest::Client::builder()
            .timeout(PROVIDER_TIMEOUT)
            // A token endpoint answers; it does not send the vault elsewhere.
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self { http, providers })
    }

    fn client(&self, provider: Provider) -> Result<&OAuthClient, OAuthError> {
        match provider {
            Provider::Notion => self.providers.notion.as_ref(),
            Provider::GoogleDrive => self.providers.google.as_ref(),
            // #382: a Tool's token is given by the Owner, never authorized through the vault; #1165: a subscription
            // has a sign-in of its own (`codex.rs`).
            Provider::Mcp | Provider::OpenaiCodex => None,
        }
        .ok_or(OAuthError::NotConfigured)
    }

    /// Where the Owner authorizes. Google is asked for `drive.readonly`, a refresh token (`access_type=offline`) and the
    /// consent screen every time (`prompt=consent`), which is what makes it give a refresh token again on reconnecting.
    pub fn authorization_url(&self, provider: Provider, state: &str, redirect_uri: &str) -> Result<String, OAuthError> {
        let client = self.client(provider)?;
        let mut params = vec![
            ("client_id", client.client_id.as_str()),
            ("redirect_uri", redirect_uri),
            ("response_type", "code"),
            ("state", state),
        ];
        match provider {
            // The public integration: the person picks the pages on Notion's screen.
            Provider::Notion => params.push(("owner", "user")),
            Provider::GoogleDrive => params.extend([
                ("scope", GOOGLE_DRIVE_SCOPE),
                ("access_type", "offline"),
                ("prompt", "consent"),
            ]),
            Provider::Mcp | Provider::OpenaiCodex => return Err(OAuthError::NotConfigured),
        }
        Url::parse_with_params(&client.authorize_url, &params)
            .map(String::from)
            .map_err(|_| OAuthError::Unavailable("the authorization address is not an address"))
    }

    /// Exchanges the code and reads the account that authorized: from the token's answer in Notion, from the Drive
    /// API's `about` in Google.
    pub async fn exchange(
        &self,
        provider: Provider,
        code: &Secret,
        redirect_uri: &str,
        now_ms: i64,
    ) -> Result<Granted, OAuthError> {
        let client = self.client(provider)?;
        let answer = self
            .token(
                provider,
                client,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", code.expose()),
                    ("redirect_uri", redirect_uri),
                ],
            )
            .await?;
        let account = match provider {
            Provider::Notion => ConnectedAccount {
                id: answer
                    .workspace_id
                    .clone()
                    .ok_or(OAuthError::Unavailable("the token's answer has no workspace"))?,
                name: answer.workspace_name.clone(),
                email: answer
                    .owner
                    .as_ref()
                    .and_then(|owner| owner.user.as_ref())
                    .and_then(|user| user.person.as_ref())
                    .and_then(|person| person.email.clone()),
            },
            Provider::GoogleDrive => self.google_account(client, &answer.access_token).await?,
            Provider::Mcp | Provider::OpenaiCodex => return Err(OAuthError::NotConfigured),
        };
        Ok(Granted {
            access_token_expires_at_ms: expires_at(answer.expires_in, now_ms),
            access_token: answer.access_token,
            refresh_token: answer.refresh_token,
            account,
        })
    }

    pub async fn refresh(
        &self,
        provider: Provider,
        refresh_token: &Secret,
        now_ms: i64,
    ) -> Result<Refreshed, OAuthError> {
        if provider == Provider::OpenaiCodex {
            return self.codex_refresh(refresh_token, now_ms).await;
        }
        let client = self.client(provider)?;
        let answer = self
            .token(
                provider,
                client,
                &[
                    ("grant_type", "refresh_token"),
                    ("refresh_token", refresh_token.expose()),
                ],
            )
            .await?;
        Ok(Refreshed {
            access_token_expires_at_ms: expires_at(answer.expires_in, now_ms),
            access_token: answer.access_token,
            refresh_token: answer.refresh_token,
        })
    }

    /// A call to the token endpoint: Notion takes JSON with the client in Basic authentication, Google a form with the
    /// client in it.
    async fn token(
        &self,
        provider: Provider,
        client: &OAuthClient,
        grant: &[(&str, &str)],
    ) -> Result<TokenAnswer, OAuthError> {
        let request = self.http.post(&client.token_url);
        let request = match provider {
            Provider::Notion => {
                let body: serde_json::Map<String, serde_json::Value> = grant
                    .iter()
                    .map(|(key, value)| ((*key).to_string(), serde_json::Value::from(*value)))
                    .collect();
                request
                    .basic_auth(&client.client_id, Some(&client.client_secret))
                    .json(&body)
            }
            Provider::Mcp | Provider::OpenaiCodex => return Err(OAuthError::NotConfigured),
            Provider::GoogleDrive => {
                let mut form = grant.to_vec();
                form.extend([
                    ("client_id", client.client_id.as_str()),
                    ("client_secret", client.client_secret.as_str()),
                ]);
                request.form(&form)
            }
        };
        let response = request
            .send()
            .await
            .map_err(|_| OAuthError::Unavailable("the token endpoint did not answer"))?;
        answer(response).await
    }

    async fn google_account(
        &self,
        client: &OAuthClient,
        access_token: &Secret,
    ) -> Result<ConnectedAccount, OAuthError> {
        let url = client
            .account_url
            .as_deref()
            .ok_or(OAuthError::Unavailable("Google's account address is not configured"))?;
        let response = self
            .http
            .get(url)
            .bearer_auth(access_token.expose())
            .send()
            .await
            .map_err(|_| OAuthError::Unavailable("the Drive API did not answer"))?;
        let about: GoogleAbout = answer(response).await?;
        Ok(ConnectedAccount {
            id: about.user.permission_id,
            name: about.user.display_name,
            email: about.user.email_address,
        })
    }
}

/// The answer as `T` on success; a 4xx is a refusal, by its OAuth `error` code; anything else is unavailable.
pub(crate) async fn answer<T: serde::de::DeserializeOwned>(response: reqwest::Response) -> Result<T, OAuthError> {
    let status = response.status();
    let body = response
        .bytes()
        .await
        .map_err(|_| OAuthError::Unavailable("the answer was cut"))?;
    if status.is_success() {
        return serde_json::from_slice(&body).map_err(|_| OAuthError::Unavailable("the answer is not what OAuth says"));
    }
    if status.is_client_error() {
        let error = serde_json::from_slice::<ErrorAnswer>(&body)
            .ok()
            .and_then(|answer| answer.error);
        return Err(OAuthError::Refused {
            invalid_grant: error.as_deref() == Some("invalid_grant"),
        });
    }
    Err(OAuthError::Unavailable(
        "the provider answered with an error of its own",
    ))
}

pub(crate) fn expires_at(expires_in: Option<i64>, now_ms: i64) -> Option<i64> {
    expires_in.map(|seconds| now_ms.saturating_add(seconds.saturating_mul(1000)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client(base: &str) -> OAuthClient {
        OAuthClient {
            client_id: "client-1".to_string(),
            client_secret: "secret-1".to_string(),
            authorize_url: format!("{base}/authorize"),
            token_url: format!("{base}/token"),
            account_url: None,
        }
    }

    fn query(url: &str) -> Vec<(String, String)> {
        let url = Url::parse(url).unwrap();
        url.query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect()
    }

    // fails if: Google is not asked for drive.readonly, a refresh token and the consent screen, or the state is lost
    #[test]
    fn google_s_address_asks_for_drive_readonly_offline_and_consent() {
        let oauth = OAuth::new(Providers {
            notion: None,
            google: Some(client("https://accounts.example")),
            openai_codex: None,
        })
        .unwrap();

        let url = oauth
            .authorization_url(Provider::GoogleDrive, "state-1", "https://app.example/api/back")
            .unwrap();

        assert!(url.starts_with("https://accounts.example/authorize?"), "{url}");
        assert_eq!(
            query(&url),
            vec![
                ("client_id".to_string(), "client-1".to_string()),
                ("redirect_uri".to_string(), "https://app.example/api/back".to_string()),
                ("response_type".to_string(), "code".to_string()),
                ("state".to_string(), "state-1".to_string()),
                ("scope".to_string(), GOOGLE_DRIVE_SCOPE.to_string()),
                ("access_type".to_string(), "offline".to_string()),
                ("prompt".to_string(), "consent".to_string()),
            ]
        );
        assert!(!url.contains("secret-1"));
    }

    // fails if: Notion's public integration is not asked with owner=user, or a provider without a client builds one
    #[test]
    fn notion_s_address_is_the_public_integration_and_a_missing_client_is_refused() {
        let oauth = OAuth::new(Providers {
            notion: Some(client("https://notion.example")),
            google: None,
            openai_codex: None,
        })
        .unwrap();

        let url = oauth
            .authorization_url(Provider::Notion, "s", "https://app.example/back")
            .unwrap();

        assert!(
            query(&url).contains(&("owner".to_string(), "user".to_string())),
            "{url}"
        );
        assert_eq!(
            oauth.authorization_url(Provider::GoogleDrive, "s", "https://app.example/back"),
            Err(OAuthError::NotConfigured)
        );
    }
}
