//! #1165 (ADR-0133): the ChatGPT sign-in of a subscription (Codex), by device code, as the Codex CLI does it: the
//! provider gives a device id and a code the person enters at its page; polling with both answers pending until the
//! person approves, then an authorization code and its PKCE verifier, which the token endpoint exchanges for the
//! tokens. The renewal is OAuth's, with the public client and no secret. No error of this module carries a token, a
//! code or the provider's answer.

use serde::Deserialize;

use crate::config::CodexClient;
use crate::contract::{ConnectedAccount, Secret};
use crate::oauth::{Granted, OAuth, OAuthError, Refreshed, answer, expires_at};

/// The claim where the access token names the ChatGPT account, as the CLI reads it.
const AUTH_CLAIM: &str = "https://api.openai.com/auth";

/// A device code the provider started.
pub struct DeviceCode {
    pub device_id: Secret,
    pub user_code: String,
    pub interval_seconds: i32,
}

/// One poll of a device code.
pub enum DevicePoll {
    Pending,
    SlowDown,
    /// The person refused.
    Denied,
    /// The provider says the device code ran out.
    Expired,
    Approved {
        code: Secret,
        verifier: Secret,
    },
}

#[derive(Deserialize)]
struct UserCodeAnswer {
    device_auth_id: Secret,
    /// The CLI takes both names.
    #[serde(alias = "usercode")]
    user_code: String,
    /// A number, or a number as text: the CLI takes both, and its default when there is none.
    #[serde(default)]
    interval: Option<serde_json::Value>,
}

/// The CLI's interval when the provider gives none.
const DEFAULT_INTERVAL_SECONDS: i32 = 5;

#[derive(Deserialize)]
struct DeviceTokenAnswer {
    authorization_code: Secret,
    code_verifier: Secret,
}

#[derive(Deserialize)]
struct TokenAnswer {
    access_token: Secret,
    refresh_token: Option<Secret>,
    id_token: Option<Secret>,
    expires_in: Option<i64>,
}

impl OAuth {
    fn codex(&self) -> Result<&CodexClient, OAuthError> {
        self.providers.openai_codex.as_ref().ok_or(OAuthError::NotConfigured)
    }

    /// Where the person enters the code.
    pub fn codex_verification_uri(&self) -> Result<String, OAuthError> {
        Ok(format!("{}/codex/device", self.codex()?.base_url))
    }

    pub async fn codex_device_code(&self) -> Result<DeviceCode, OAuthError> {
        let client = self.codex()?;
        let response = self
            .http
            .post(format!("{}/api/accounts/deviceauth/usercode", client.base_url))
            .json(&serde_json::json!({ "client_id": client.client_id }))
            .send()
            .await
            .map_err(|_| OAuthError::Unavailable("the device code endpoint did not answer"))?;
        let started: UserCodeAnswer = answer(response).await?;
        let interval_seconds = match &started.interval {
            None | Some(serde_json::Value::Null) => Some(i64::from(DEFAULT_INTERVAL_SECONDS)),
            Some(serde_json::Value::Number(number)) => number.as_i64(),
            Some(serde_json::Value::String(text)) => text.trim().parse().ok(),
            Some(_) => None,
        }
        .and_then(|seconds| i32::try_from(seconds).ok())
        .filter(|seconds| *seconds >= 0)
        .ok_or(OAuthError::Unavailable("the device code has no interval"))?;
        Ok(DeviceCode {
            device_id: started.device_auth_id,
            user_code: started.user_code,
            interval_seconds,
        })
    }

    /// Asks once whether the person approved. The CLI's reading of the answer: 403 and 404 are pending, as the error
    /// `deviceauth_authorization_pending`; `slow_down` and a 429 ask for a longer interval. Only the provider's own
    /// words end the flow (`access_denied`, `expired_token`); any other refusal is a moment's trouble, tried again at
    /// the next interval.
    pub async fn codex_poll(&self, device_id: &Secret, user_code: &str) -> Result<DevicePoll, OAuthError> {
        let client = self.codex()?;
        let response = self
            .http
            .post(format!("{}/api/accounts/deviceauth/token", client.base_url))
            .json(&serde_json::json!({ "device_auth_id": device_id.expose(), "user_code": user_code }))
            .send()
            .await
            .map_err(|_| OAuthError::Unavailable("the device token endpoint did not answer"))?;
        let status = response.status();
        if status.is_success() {
            let approved: DeviceTokenAnswer = answer(response).await?;
            return Ok(DevicePoll::Approved {
                code: approved.authorization_code,
                verifier: approved.code_verifier,
            });
        }
        if status.is_server_error() {
            return Err(OAuthError::Unavailable(
                "the provider answered with an error of its own",
            ));
        }
        // The provider's own words first, whatever the status: a 403 may carry an explicit refusal or expiry.
        let body: serde_json::Value = response.json().await.unwrap_or_default();
        let code = match &body["error"] {
            serde_json::Value::String(code) => Some(code.as_str()),
            error => error["code"].as_str(),
        };
        match code {
            Some("deviceauth_authorization_pending" | "authorization_pending") => Ok(DevicePoll::Pending),
            Some("slow_down") => Ok(DevicePoll::SlowDown),
            Some("access_denied" | "authorization_declined") => Ok(DevicePoll::Denied),
            Some("expired_token" | "deviceauth_expired") => Ok(DevicePoll::Expired),
            _ if status.as_u16() == 403 || status.as_u16() == 404 => Ok(DevicePoll::Pending),
            _ if status.as_u16() == 429 => Ok(DevicePoll::SlowDown),
            _ => Err(OAuthError::Unavailable("the provider refused the poll")),
        }
    }

    /// Exchanges the approved code for the tokens, and reads the account from them: the ChatGPT account from the access
    /// token's claims, the email from the id token's.
    pub async fn codex_exchange(&self, code: &Secret, verifier: &Secret, now_ms: i64) -> Result<Granted, OAuthError> {
        let client = self.codex()?;
        let redirect_uri = format!("{}/deviceauth/callback", client.base_url);
        let answer = self
            .codex_token(&[
                ("grant_type", "authorization_code"),
                ("client_id", client.client_id.as_str()),
                ("code", code.expose()),
                ("code_verifier", verifier.expose()),
                ("redirect_uri", redirect_uri.as_str()),
            ])
            .await?;
        let account_id = claims(&answer.access_token)
            .and_then(|claims| claims[AUTH_CLAIM]["chatgpt_account_id"].as_str().map(str::to_string))
            .filter(|id| !id.is_empty())
            .ok_or(OAuthError::Unavailable("the access token names no ChatGPT account"))?;
        let email = answer
            .id_token
            .as_ref()
            .and_then(claims)
            .and_then(|claims| claims["email"].as_str().map(str::to_string));
        // A subscription the vault cannot renew would stop working within the hour; it is not kept.
        let refresh_token = answer
            .refresh_token
            .ok_or(OAuthError::Unavailable("the grant has no refresh token"))?;
        Ok(Granted {
            access_token_expires_at_ms: Some(end_of(&answer.access_token, answer.expires_in, now_ms)?),
            access_token: answer.access_token,
            refresh_token: Some(refresh_token),
            account: ConnectedAccount {
                id: account_id,
                name: None,
                email,
            },
        })
    }

    pub(crate) async fn codex_refresh(&self, refresh_token: &Secret, now_ms: i64) -> Result<Refreshed, OAuthError> {
        let client = self.codex()?;
        let answer = self
            .codex_token(&[
                ("grant_type", "refresh_token"),
                ("client_id", client.client_id.as_str()),
                ("refresh_token", refresh_token.expose()),
            ])
            .await?;
        Ok(Refreshed {
            access_token_expires_at_ms: Some(end_of(&answer.access_token, answer.expires_in, now_ms)?),
            access_token: answer.access_token,
            refresh_token: answer.refresh_token,
        })
    }

    /// The token endpoint. Its permanent refusals of a refresh token, as the CLI reads them (a 401, or the codes
    /// `refresh_token_expired`, `refresh_token_reused`, `refresh_token_invalidated` and `invalid_grant`), are the
    /// refusal that marks the credential invalid, so it is not renewed again on every read.
    async fn codex_token(&self, form: &[(&str, &str)]) -> Result<TokenAnswer, OAuthError> {
        let client = self.codex()?;
        let response = self
            .http
            .post(format!("{}/oauth/token", client.base_url))
            .form(form)
            .send()
            .await
            .map_err(|_| OAuthError::Unavailable("the token endpoint did not answer"))?;
        let status = response.status();
        if status.as_u16() == 429 {
            return Err(OAuthError::Unavailable("the token endpoint is rate limited"));
        }
        if !status.is_client_error() {
            return answer(response).await;
        }
        let body: serde_json::Value = response.json().await.unwrap_or_default();
        let code = match &body["error"] {
            serde_json::Value::String(code) => Some(code.as_str()),
            error => error["code"].as_str(),
        };
        let permanent = status.as_u16() == 401
            || matches!(
                code,
                Some("invalid_grant" | "refresh_token_expired" | "refresh_token_reused" | "refresh_token_invalidated")
            );
        Err(OAuthError::Refused {
            invalid_grant: permanent,
        })
    }
}

/// When the access token ends: `expires_in` when the provider says it, else the JWT's `exp` (the CLI's own fixture
/// leaves `expires_in` out). A token whose end cannot be told is refused: without an end it would never be renewed.
fn end_of(access_token: &Secret, expires_in: Option<i64>, now_ms: i64) -> Result<i64, OAuthError> {
    expires_at(expires_in, now_ms)
        .or_else(|| {
            claims(access_token)
                .and_then(|claims| claims["exp"].as_i64())
                .map(|seconds| seconds.saturating_mul(1000))
        })
        .ok_or(OAuthError::Unavailable("the access token's end cannot be told"))
}

/// The claims of a JWT, unverified: it came from the provider over TLS, and only names the account.
fn claims(token: &Secret) -> Option<serde_json::Value> {
    use base64::Engine;
    let payload = token.expose().split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    // fails if: the account is not read from the access token's claim, or a token that is not a JWT is read as one
    #[test]
    fn the_claims_of_a_jwt_are_read_and_anything_else_is_none() {
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(r#"{"https://api.openai.com/auth":{"chatgpt_account_id":"acct-1"}}"#);
        let token = Secret::new(format!("header.{payload}.signature"));

        assert_eq!(claims(&token).unwrap()[AUTH_CLAIM]["chatgpt_account_id"], "acct-1");
        assert!(claims(&Secret::new("opaque-token".to_string())).is_none());
        assert!(claims(&Secret::new("a.%%%.c".to_string())).is_none());
    }
}
