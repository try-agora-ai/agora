//! #1165 (ADR-0133): a subscription connected by device code. The API starts the flow and gets what the screen shows;
//! each poll of the API asks the provider at most once, no faster than its interval, under the row's lock. When the
//! person approves, the vault exchanges the code and keeps the tokens as the Connection's credential, in the same
//! transaction that ends the flow, so a flow connects once.

use super::{Vault, VaultError, check_account, now_ms};
use crate::cipher::{Context, Field};
use crate::codex::DevicePoll;
use crate::contract::{
    DeviceAuthorizationPollRequest, DeviceAuthorizationPollResponse, DeviceAuthorizationRequest,
    DeviceAuthorizationResponse, DeviceAuthorizationStatus, Provider, Secret, Tokens,
};
use crate::device_store::{self, NewDeviceAuthorization};
use crate::ids::{CredentialId, DeviceAuthorizationId};
use crate::oauth::OAuthError;
use crate::store::{self, NewCredential};

/// How long a device code lives at the provider, as the Codex CLI waits for it.
const DEVICE_CODE_LIFETIME_MS: i64 = 15 * 60_000;
/// What `slow_down` adds to the interval (RFC 8628, 3.5).
const SLOW_DOWN_SECONDS: i32 = 5;

const fn answer(status: DeviceAuthorizationStatus) -> DeviceAuthorizationPollResponse {
    DeviceAuthorizationPollResponse {
        status,
        credential_id: None,
        account: None,
    }
}

impl Vault {
    pub async fn start_device_authorization(
        &self,
        request: DeviceAuthorizationRequest,
    ) -> Result<DeviceAuthorizationResponse, VaultError> {
        if request.provider != Provider::OpenaiCodex {
            return Err(VaultError::InvalidRequest(
                "only a subscription connects by device code".to_string(),
            ));
        }
        let verification_uri = self.oauth.codex_verification_uri()?;
        let device = self.oauth.codex_device_code().await?;
        let context = Context {
            workspace: request.workspace_id,
            connection: request.connection_id,
            person: None,
            field: Field::DeviceCode,
        };
        let sealed_device_code = self
            .cipher
            .seal(device.device_id.expose(), &context)
            .map_err(VaultError::Seal)?;
        let sealed_user_code = self
            .cipher
            .seal(
                &device.user_code,
                &Context {
                    field: Field::UserCode,
                    ..context
                },
            )
            .map_err(VaultError::Seal)?;
        let id = DeviceAuthorizationId::new_v7();
        let expires_at_ms = now_ms() + DEVICE_CODE_LIFETIME_MS;
        device_store::insert(
            &self.pool,
            NewDeviceAuthorization {
                id,
                workspace: request.workspace_id,
                connection: request.connection_id,
                sealed_device_code,
                sealed_user_code,
                key_version: self.cipher.version(),
                interval_seconds: device.interval_seconds,
                expires_at_ms,
            },
        )
        .await?;
        tracing::info!(authorization = %id, provider = "openai_codex", "device authorization started");
        Ok(DeviceAuthorizationResponse {
            authorization_id: id,
            verification_uri,
            user_code: device.user_code,
            interval_seconds: device.interval_seconds,
            expires_at_ms,
        })
    }

    pub async fn poll_device_authorization(
        &self,
        request: DeviceAuthorizationPollRequest,
    ) -> Result<DeviceAuthorizationPollResponse, VaultError> {
        let (workspace, id) = (request.workspace_id, request.authorization_id);
        let mut tx = self.pool.begin().await?;
        let row = device_store::lock(&mut *tx, workspace, id)
            .await?
            .ok_or(VaultError::AuthorizationNotFound)?;
        match row.status {
            DeviceAuthorizationStatus::Connected => {
                let credential = row.credential.ok_or(VaultError::NotFound)?;
                let stored = store::find_credential(&mut *tx, workspace, credential)
                    .await?
                    .ok_or(VaultError::NotFound)?;
                return Ok(DeviceAuthorizationPollResponse {
                    status: DeviceAuthorizationStatus::Connected,
                    credential_id: Some(credential),
                    account: Some(stored.account),
                });
            }
            DeviceAuthorizationStatus::Denied | DeviceAuthorizationStatus::Expired => return Ok(answer(row.status)),
            DeviceAuthorizationStatus::Pending | DeviceAuthorizationStatus::SlowDown => {}
        }
        let now = now_ms();
        if now >= row.expires_at_ms {
            device_store::finish(&mut *tx, workspace, id, DeviceAuthorizationStatus::Expired, None).await?;
            tx.commit().await?;
            self.record_device(id, None, "expired");
            return Ok(answer(DeviceAuthorizationStatus::Expired));
        }
        if now < row.next_poll_at_ms {
            return Ok(answer(DeviceAuthorizationStatus::Pending));
        }
        let open = |sealed: &[u8], field| {
            let context = Context {
                workspace,
                connection: row.connection,
                person: None,
                field,
            };
            self.cipher
                .open(row.key_version, sealed, &context)
                .map(Secret::new)
                .map_err(VaultError::Seal)
        };
        // An approval kept from a poll whose exchange failed is exchanged again; the provider no longer knows the device.
        let approval = match &row.sealed_approval {
            Some((code, verifier)) => Some((
                open(code, Field::AuthorizationCode)?,
                open(verifier, Field::CodeVerifier)?,
            )),
            None => None,
        };
        let (code, verifier) = match approval {
            Some(approval) => approval,
            None => {
                let device_id = open(&row.sealed_device_code, Field::DeviceCode)?;
                let user_code = open(&row.sealed_user_code, Field::UserCode)?;
                // The row's lock is held through the provider's answer, at most its timeout: it is this flow's alone.
                match self.oauth.codex_poll(&device_id, user_code.expose()).await {
                    Ok(DevicePoll::Approved { code, verifier }) => {
                        let seal = |value: &Secret, field| {
                            let context = Context {
                                workspace,
                                connection: row.connection,
                                person: None,
                                field,
                            };
                            self.cipher.seal(value.expose(), &context).map_err(VaultError::Seal)
                        };
                        let (sealed_code, sealed_verifier) = (
                            seal(&code, Field::AuthorizationCode)?,
                            seal(&verifier, Field::CodeVerifier)?,
                        );
                        // Committed before the exchange is asked: a vault that stops while it waits keeps the approval,
                        // which the provider will not give again. The next poll, or the exchange below under a fresh
                        // lock, takes it from the row.
                        device_store::keep_approval(&mut *tx, workspace, id, &sealed_code, &sealed_verifier).await?;
                        tx.commit().await?;
                        tx = self.pool.begin().await?;
                        let current = device_store::lock(&mut *tx, workspace, id)
                            .await?
                            .ok_or(VaultError::AuthorizationNotFound)?;
                        if current.status != DeviceAuthorizationStatus::Pending || current.sealed_approval.is_none() {
                            // Another poll took the approval in between; the next poll reads what it left.
                            return Ok(answer(DeviceAuthorizationStatus::Pending));
                        }
                        (code, verifier)
                    }
                    Ok(DevicePoll::Pending) => {
                        device_store::wait(&mut *tx, workspace, id, row.interval_seconds).await?;
                        tx.commit().await?;
                        return Ok(answer(DeviceAuthorizationStatus::Pending));
                    }
                    Ok(DevicePoll::SlowDown) => {
                        let interval = row.interval_seconds.saturating_add(SLOW_DOWN_SECONDS);
                        device_store::wait(&mut *tx, workspace, id, interval).await?;
                        tx.commit().await?;
                        return Ok(answer(DeviceAuthorizationStatus::SlowDown));
                    }
                    Ok(outcome @ (DevicePoll::Denied | DevicePoll::Expired)) => {
                        let (status, name) = match outcome {
                            DevicePoll::Denied => (DeviceAuthorizationStatus::Denied, "denied"),
                            _ => (DeviceAuthorizationStatus::Expired, "expired"),
                        };
                        device_store::finish(&mut *tx, workspace, id, status, None).await?;
                        tx.commit().await?;
                        self.record_device(id, None, name);
                        return Ok(answer(status));
                    }
                    Err(error) => {
                        // The next try waits the interval too: a provider down is not asked on every poll of the API.
                        device_store::wait(&mut *tx, workspace, id, row.interval_seconds).await?;
                        tx.commit().await?;
                        return Err(error.into());
                    }
                }
            }
        };
        let granted = match self.oauth.codex_exchange(&code, &verifier, now).await {
            Ok(granted) => granted,
            Err(OAuthError::Refused { invalid_grant: true }) => {
                // The provider no longer takes the code: the approval is spent, and connecting again starts over.
                device_store::finish(&mut *tx, workspace, id, DeviceAuthorizationStatus::Denied, None).await?;
                tx.commit().await?;
                self.record_device(id, None, "denied");
                return Ok(answer(DeviceAuthorizationStatus::Denied));
            }
            Err(error) => {
                // The approval is kept, sealed, for the next poll after the interval.
                device_store::wait(&mut *tx, workspace, id, row.interval_seconds).await?;
                tx.commit().await?;
                return Err(error.into());
            }
        };
        check_account(&granted.account)?;
        let tokens = self.seal(
            workspace,
            row.connection,
            None,
            &Tokens {
                access_token: granted.access_token,
                refresh_token: granted.refresh_token,
                access_token_expires_at_ms: granted.access_token_expires_at_ms,
            },
        )?;
        let credential = store::insert_credential(
            &mut *tx,
            NewCredential {
                workspace,
                connection: row.connection,
                provider: Provider::OpenaiCodex,
                tokens,
                account: &granted.account,
                oauth: None,
                person: None,
                scope: None,
            },
        )
        .await?
        .ok_or(VaultError::Exists)?;
        device_store::finish(
            &mut *tx,
            workspace,
            id,
            DeviceAuthorizationStatus::Connected,
            Some(credential),
        )
        .await?;
        tx.commit().await?;
        self.record_device(id, Some(credential), "connected");
        Ok(DeviceAuthorizationPollResponse {
            status: DeviceAuthorizationStatus::Connected,
            credential_id: Some(credential),
            account: Some(granted.account),
        })
    }

    fn record_device(&self, id: DeviceAuthorizationId, credential: Option<CredentialId>, outcome: &'static str) {
        match credential {
            Some(credential) => tracing::info!(
                authorization = %id, credential = %credential, provider = "openai_codex", outcome,
                "device authorization finished"
            ),
            None => {
                tracing::info!(authorization = %id, provider = "openai_codex", outcome, "device authorization finished")
            }
        }
    }
}
