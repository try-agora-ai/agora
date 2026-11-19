//! #1165 (ADR-0133): the only code that reads or writes `device_authorization`, the device codes a workspace started to
//! connect a subscription. Every query takes the workspace and filters by it. The provider's device id arrives sealed.

use sqlx::PgExecutor;
use uuid::Uuid;

use crate::contract::DeviceAuthorizationStatus;
use crate::ids::{ConnectionId, CredentialId, DeviceAuthorizationId, WorkspaceId};
use crate::store::StoreError;

pub struct NewDeviceAuthorization<'a> {
    pub id: DeviceAuthorizationId,
    pub workspace: WorkspaceId,
    pub connection: ConnectionId,
    pub sealed_device_code: Vec<u8>,
    pub key_version: i16,
    pub user_code: &'a str,
    pub interval_seconds: i32,
    pub expires_at_ms: i64,
}

#[derive(sqlx::FromRow)]
struct Record {
    connection_id: Uuid,
    encrypted_device_code: Vec<u8>,
    key_version: i16,
    user_code: String,
    interval_seconds: i32,
    next_poll_at_ms: i64,
    expires_at_ms: i64,
    status: String,
    credential_id: Option<Uuid>,
}

pub struct DeviceAuthorizationRow {
    pub connection: ConnectionId,
    pub sealed_device_code: Vec<u8>,
    pub key_version: i16,
    pub user_code: String,
    pub interval_seconds: i32,
    pub next_poll_at_ms: i64,
    pub expires_at_ms: i64,
    pub status: DeviceAuthorizationStatus,
    pub credential: Option<CredentialId>,
}

fn status_column(status: DeviceAuthorizationStatus) -> &'static str {
    match status {
        // `slow_down` is an answer, never a state: the row stays pending with a longer interval.
        DeviceAuthorizationStatus::Pending | DeviceAuthorizationStatus::SlowDown => "pending",
        DeviceAuthorizationStatus::Connected => "connected",
        DeviceAuthorizationStatus::Denied => "denied",
        DeviceAuthorizationStatus::Expired => "expired",
    }
}

fn status_from_column(column: &str) -> Result<DeviceAuthorizationStatus, StoreError> {
    match column {
        "pending" => Ok(DeviceAuthorizationStatus::Pending),
        "connected" => Ok(DeviceAuthorizationStatus::Connected),
        "denied" => Ok(DeviceAuthorizationStatus::Denied),
        "expired" => Ok(DeviceAuthorizationStatus::Expired),
        _ => Err(sqlx::Error::Decode("unknown device authorization status".into())),
    }
}

/// Kept pending, to be asked of the provider at once.
pub async fn insert(executor: impl PgExecutor<'_>, new: NewDeviceAuthorization<'_>) -> Result<(), StoreError> {
    sqlx::query(
        "INSERT INTO device_authorization (id, workspace_id, connection_id, provider, encrypted_device_code,
           key_version, user_code, interval_seconds, next_poll_at, expires_at)
         VALUES ($1, $2, $3, 'openai_codex', $4, $5, $6, $7, now(), to_timestamp($8::bigint / 1000.0))",
    )
    .bind(new.id.uuid())
    .bind(new.workspace.uuid())
    .bind(new.connection.uuid())
    .bind(&new.sealed_device_code)
    .bind(new.key_version)
    .bind(new.user_code)
    .bind(new.interval_seconds)
    .bind(new.expires_at_ms)
    .execute(executor)
    .await?;
    Ok(())
}

/// The device code of the workspace, held until the transaction ends: two polls at once ask the provider once, and
/// an approved code is exchanged once.
pub async fn lock(
    executor: impl PgExecutor<'_>,
    workspace: WorkspaceId,
    id: DeviceAuthorizationId,
) -> Result<Option<DeviceAuthorizationRow>, StoreError> {
    let record: Option<Record> = sqlx::query_as(
        "SELECT connection_id, encrypted_device_code, key_version, user_code, interval_seconds,
           (extract(epoch FROM next_poll_at) * 1000)::bigint AS next_poll_at_ms,
           (extract(epoch FROM expires_at) * 1000)::bigint AS expires_at_ms,
           status, credential_id
         FROM device_authorization WHERE workspace_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(workspace.uuid())
    .bind(id.uuid())
    .fetch_optional(executor)
    .await?;
    record
        .map(|record| {
            Ok(DeviceAuthorizationRow {
                connection: ConnectionId::from_uuid(record.connection_id),
                sealed_device_code: record.encrypted_device_code,
                key_version: record.key_version,
                user_code: record.user_code,
                interval_seconds: record.interval_seconds,
                next_poll_at_ms: record.next_poll_at_ms,
                expires_at_ms: record.expires_at_ms,
                status: status_from_column(&record.status)?,
                credential: record.credential_id.map(CredentialId::from_uuid),
            })
        })
        .transpose()
}

/// Still pending: the next poll waits `interval_seconds` from now.
pub async fn wait(
    executor: impl PgExecutor<'_>,
    workspace: WorkspaceId,
    id: DeviceAuthorizationId,
    interval_seconds: i32,
) -> Result<(), StoreError> {
    sqlx::query(
        "UPDATE device_authorization
         SET interval_seconds = $3, next_poll_at = now() + make_interval(secs => $3), updated_at = now()
         WHERE workspace_id = $1 AND id = $2",
    )
    .bind(workspace.uuid())
    .bind(id.uuid())
    .bind(interval_seconds)
    .execute(executor)
    .await?;
    Ok(())
}

/// Ends the flow: `connected` with its credential, `denied` or `expired`. The device id is kept sealed until the row is
/// cleaned up; it no longer works at the provider.
pub async fn finish(
    executor: impl PgExecutor<'_>,
    workspace: WorkspaceId,
    id: DeviceAuthorizationId,
    status: DeviceAuthorizationStatus,
    credential: Option<CredentialId>,
) -> Result<(), StoreError> {
    sqlx::query(
        "UPDATE device_authorization SET status = $3, credential_id = $4, updated_at = now()
         WHERE workspace_id = $1 AND id = $2",
    )
    .bind(workspace.uuid())
    .bind(id.uuid())
    .bind(status_column(status))
    .bind(credential.map(|credential| credential.uuid()))
    .execute(executor)
    .await?;
    Ok(())
}
