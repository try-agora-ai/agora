#![cfg(test)]
mod common;

use common::{API, TestVault, connection, store_body, workspace};
use serde_json::{Value, json};
use sqlx::Row;

fn credential(workspace: &str, credential: &str) -> Value {
    json!({ "workspace_id": workspace, "credential_id": credential })
}

fn replace_body(workspace: &str, credential: &str, access: &str) -> Value {
    json!({
        "workspace_id": workspace,
        "credential_id": credential,
        "tokens": { "access_token": access, "refresh_token": null, "access_token_expires_at_ms": null },
        "account": { "id": "notion-workspace-1", "name": "Acme renamed", "email": null },
    })
}

// fails if: a token reaches the database in plain text, or without the version of the key that sealed it
#[tokio::test]
async fn the_stored_row_holds_neither_token_in_plain_text() {
    let vault = TestVault::start().await;
    let ws = workspace();
    let id = vault
        .store(
            &ws,
            &connection(),
            "plain-access-token-1234",
            "plain-refresh-token-5678",
        )
        .await;

    let mut db = vault.admin().await;
    let row = sqlx::query(
        "SELECT encrypted_access_token, encrypted_refresh_token, key_version, to_jsonb(credential)::text AS whole
         FROM credential WHERE id = $1",
    )
    .bind(id.split_once('_').unwrap().1.parse::<uuid::Uuid>().unwrap())
    .fetch_one(&mut db)
    .await
    .unwrap();
    let access: Vec<u8> = row.get("encrypted_access_token");
    let refresh: Vec<u8> = row.get("encrypted_refresh_token");
    let whole: String = row.get("whole");

    // Nonce (12) + the token's bytes + tag (16).
    assert_eq!((access.len(), refresh.len()), (12 + 23 + 16, 12 + 24 + 16));
    for column in [&access, &refresh] {
        assert!(!contains(column, b"plain-access-token-1234") && !contains(column, b"plain-refresh-token-5678"));
    }
    assert!(
        !whole.contains("plain-access") && !whole.contains("plain-refresh"),
        "{whole}"
    );
    assert_eq!(row.get::<i16, _>("key_version"), 1);
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|window| window == needle)
}

// fails if: storing, reading, replacing or retiring a credential does not do what it says, or a retired credential
// is still read
#[tokio::test]
async fn a_credential_is_stored_read_replaced_and_retired_and_then_no_longer_read() {
    let vault = TestVault::start().await;
    let (ws, conn) = (workspace(), connection());
    let id = vault.store(&ws, &conn, "first-access", "first-refresh").await;
    assert!(id.starts_with("credential_"), "{id}");

    let (status, metadata) = vault
        .post_as("/v1/credentials/metadata", &credential(&ws, &id), Some(API))
        .await;
    assert_eq!(status, 200, "{metadata}");
    assert_eq!(
        (
            &metadata["credential_id"],
            &metadata["connection_id"],
            &metadata["provider"],
            &metadata["status"],
            &metadata["has_refresh_token"],
            &metadata["access_token_expires_at_ms"],
        ),
        (
            &json!(id),
            &json!(conn),
            &json!("notion"),
            &json!("active"),
            &json!(true),
            &json!(1_760_000_000_000_i64)
        )
    );
    assert_eq!(
        metadata["account"],
        json!({ "id": "notion-workspace-1", "name": "Acme", "email": "admin@acme.test" })
    );
    assert!(!metadata.to_string().contains("first-access") && !metadata.to_string().contains("first-refresh"));

    let (status, token) = vault.read_token(&ws, &id).await;
    assert_eq!(
        (status, token),
        (
            200,
            json!({ "access_token": "first-access", "access_token_expires_at_ms": 1_760_000_000_000_i64 })
        )
    );

    let (status, replaced) = vault
        .post_as(
            "/v1/credentials/replace",
            &replace_body(&ws, &id, "second-access"),
            Some(API),
        )
        .await;
    assert_eq!(status, 200, "{replaced}");
    assert_eq!(
        (
            &replaced["account"]["name"],
            &replaced["has_refresh_token"],
            &replaced["access_token_expires_at_ms"]
        ),
        (&json!("Acme renamed"), &json!(false), &Value::Null)
    );
    let (status, token) = vault.read_token(&ws, &id).await;
    assert_eq!(
        (status, token),
        (
            200,
            json!({ "access_token": "second-access", "access_token_expires_at_ms": null })
        )
    );

    let (status, retired) = vault
        .post_as("/v1/credentials/retire", &credential(&ws, &id), Some(API))
        .await;
    assert_eq!((status, &retired["credential_id"]), (200, &json!(id)), "{retired}");

    let (token, _) = vault.read_token(&ws, &id).await;
    let (metadata, problem) = vault
        .post_as("/v1/credentials/metadata", &credential(&ws, &id), Some(API))
        .await;
    let (replace, _) = vault
        .post_as(
            "/v1/credentials/replace",
            &replace_body(&ws, &id, "third-access"),
            Some(API),
        )
        .await;
    let (retire_again, _) = vault
        .post_as("/v1/credentials/retire", &credential(&ws, &id), Some(API))
        .await;
    assert_eq!((token, metadata, replace, retire_again), (404, 404, 404, 404));
    assert_eq!(problem["code"], json!("credential_not_found"));

    // The Connection can store a new credential once the old one is retired; the old row stays (ADR-0024).
    let again = vault.store(&ws, &conn, "new-access", "new-refresh").await;
    assert_ne!(again, id);
    let mut db = vault.admin().await;
    let statuses: Vec<String> = sqlx::query_scalar("SELECT status FROM credential ORDER BY created_at, id")
        .fetch_all(&mut db)
        .await
        .unwrap();
    assert_eq!(statuses, vec!["retired", "active"]);
}

// fails if: a Connection ends up with two credentials in use
#[tokio::test]
async fn a_connection_with_a_credential_in_use_cannot_store_another() {
    let vault = TestVault::start().await;
    let (ws, conn) = (workspace(), connection());
    vault.store(&ws, &conn, "access", "refresh").await;

    let (status, problem) = vault
        .post_as("/v1/credentials", &store_body(&ws, &conn, "other", "other"), Some(API))
        .await;

    assert_eq!((status, problem["code"].as_str()), (409, Some("credential_exists")));
}

// fails if: another workspace can read, replace or retire a credential, or learns that it exists
#[tokio::test]
async fn another_workspace_gets_not_found_for_every_operation() {
    let vault = TestVault::start().await;
    let (owner, outsider) = (workspace(), workspace());
    let id = vault.store(&owner, &connection(), "access", "refresh").await;

    let (token, problem) = vault.read_token(&outsider, &id).await;
    let (metadata, _) = vault
        .post_as("/v1/credentials/metadata", &credential(&outsider, &id), Some(API))
        .await;
    let (replace, _) = vault
        .post_as(
            "/v1/credentials/replace",
            &replace_body(&outsider, &id, "stolen"),
            Some(API),
        )
        .await;
    let (retire, _) = vault
        .post_as("/v1/credentials/retire", &credential(&outsider, &id), Some(API))
        .await;

    assert_eq!((token, metadata, replace, retire), (404, 404, 404, 404));
    assert_eq!(problem["code"], json!("credential_not_found"));
    let (status, still) = vault.read_token(&owner, &id).await;
    assert_eq!((status, &still["access_token"]), (200, &json!("access")));
}

// fails if: the Connectors get the access token of a credential the provider stopped accepting, or the
// reconnection does not make it active again
#[tokio::test]
async fn an_invalid_credential_is_not_read_until_its_tokens_are_replaced() {
    let vault = TestVault::start().await;
    let ws = workspace();
    let id = vault.store(&ws, &connection(), "access", "refresh").await;
    // #247 marks it when the renewal fails; here the test does it.
    let mut db = vault.admin().await;
    sqlx::query("UPDATE credential SET status = 'invalid'")
        .execute(&mut db)
        .await
        .unwrap();

    let (_, metadata) = vault
        .post_as("/v1/credentials/metadata", &credential(&ws, &id), Some(API))
        .await;
    let (status, problem) = vault.read_token(&ws, &id).await;
    assert_eq!(metadata["status"], json!("invalid"));
    assert_eq!((status, problem["code"].as_str()), (409, Some("credential_invalid")));

    let (replaced, body) = vault
        .post_as(
            "/v1/credentials/replace",
            &replace_body(&ws, &id, "reconnected"),
            Some(API),
        )
        .await;
    let (status, token) = vault.read_token(&ws, &id).await;
    assert_eq!((replaced, &body["status"]), (200, &json!("active")));
    assert_eq!((status, &token["access_token"]), (200, &json!("reconnected")));
}

// fails if: a malformed body is accepted, as a token that is empty or an id of another kind
#[tokio::test]
async fn a_malformed_credential_is_refused() {
    let vault = TestVault::start().await;
    let ws = workspace();
    let mut empty_token = store_body(&ws, &connection(), "access", "refresh");
    empty_token["tokens"]["access_token"] = json!("");
    let mut wrong_kind = store_body(&ws, &connection(), "access", "refresh");
    wrong_kind["connection_id"] = json!(workspace());
    let mut no_account = store_body(&ws, &connection(), "access", "refresh");
    no_account["account"]["id"] = json!(" ");
    let mut google = store_body(&ws, &connection(), "access", "refresh");
    google["provider"] = json!("google_drive");
    let mut dropbox = store_body(&ws, &connection(), "access", "refresh");
    dropbox["provider"] = json!("dropbox");

    for body in [empty_token, wrong_kind, no_account, dropbox] {
        let (status, problem) = vault.post_as("/v1/credentials", &body, Some(API)).await;
        assert_eq!(
            (status, problem["code"].as_str()),
            (400, Some("invalid_request")),
            "{body}"
        );
    }
    let (status, _) = vault.post_as("/v1/credentials", &google, Some(API)).await;
    assert_eq!(status, 201);
}
