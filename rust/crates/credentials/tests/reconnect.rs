//! The reconnection in the vault (#255): the code of a new authorization exchanged into the credential a Connection
//! already has, against a fake provider on the network and the real Postgres; and the credential marked invalid by
//! the API, only while it holds the authorization the API names.
#![cfg(test)]

mod common;

use common::fake_provider::{Account, FakeProvider};
use common::{API, CONNECTORS, TestVault, connection, workspace};
use serde_json::{Value, json};

const SECRET: &str = "fake-client-secret-of-the-test";
const REDIRECT: &str = "http://web.test/api/library/connections/callback";

fn account(id: &str) -> Account {
    Account {
        id: id.to_string(),
        name: format!("{id} name"),
        email: format!("{id}@acme.test"),
    }
}

async fn setup() -> (FakeProvider, TestVault) {
    let provider = FakeProvider::start(SECRET).await;
    let vault = TestVault::start_with(provider.providers()).await;
    (provider, vault)
}

/// Connects a Connection of `provider` as `account` and returns the workspace and the credential's id.
async fn connected(fake: &FakeProvider, vault: &TestVault, provider: &str, id: &str) -> (String, String) {
    let (ws, conn) = (workspace(), connection());
    let body = json!({
        "workspace_id": ws,
        "connection_id": conn,
        "provider": provider,
        "code": fake.code_for(account(id)),
        "redirect_uri": REDIRECT,
    });
    let (status, answer) = vault.post_as("/v1/oauth/connect", &body, Some(API)).await;
    assert_eq!(status, 201, "{answer}");
    (ws, answer["credential_id"].as_str().expect("credential").to_string())
}

fn reconnect_body(ws: &str, credential: &str, provider: &str, code: &str, same_account: bool) -> Value {
    json!({
        "workspace_id": ws,
        "credential_id": credential,
        "provider": provider,
        "code": code,
        "redirect_uri": REDIRECT,
        "same_account": same_account,
    })
}

async fn reconnect(vault: &TestVault, body: &Value) -> (u16, Value) {
    vault.post_as("/v1/oauth/reconnect", body, Some(API)).await
}

async fn metadata(vault: &TestVault, ws: &str, credential: &str) -> Value {
    let one = json!({ "workspace_id": ws, "credential_id": credential });
    let (status, body) = vault.post_as("/v1/credentials/metadata", &one, Some(API)).await;
    assert_eq!(status, 200, "{body}");
    body
}

// fails if: a reconnection held to the credential's account takes another one, changes the credential on its way to
// the refusal, or does not name the account it refused (#298), without its tokens
#[tokio::test]
async fn another_account_is_refused_when_the_same_one_is_asked_and_the_credential_keeps_its_tokens() {
    let (provider, vault) = setup().await;
    let (ws, credential) = connected(&provider, &vault, "notion", "notion-ws-acme").await;
    let (_, before) = vault.read_token(&ws, &credential).await;

    let code = provider.code_for(account("notion-ws-other"));
    let (status, body) = reconnect(&vault, &reconnect_body(&ws, &credential, "notion", &code, true)).await;

    assert_eq!((status, body["code"].as_str()), (409, Some("account_mismatch")));
    assert_eq!(
        body["account"],
        json!({ "id": "notion-ws-other", "name": "notion-ws-other name", "email": "notion-ws-other@acme.test" })
    );
    assert!(!body.to_string().contains("access_token"), "{body}");
    let (read, after) = vault.read_token(&ws, &credential).await;
    assert_eq!((read, &after["access_token"]), (200, &before["access_token"]));
    assert!(provider.takes(after["access_token"].as_str().expect("token")));
    let kept = metadata(&vault, &ws, &credential).await;
    assert_eq!(
        (&kept["account"]["id"], &kept["status"]),
        (&json!("notion-ws-acme"), &json!("active"))
    );
}

// fails if: a credential the provider revoked stays invalid after the reconnection with its own account, or the
// reconnection makes another credential instead of replacing the tokens of this one
#[tokio::test]
async fn a_revoked_credential_reconnected_with_its_account_is_active_again_with_the_new_tokens() {
    let (provider, vault) = setup().await;
    let (ws, credential) = connected(&provider, &vault, "notion", "notion-ws-acme").await;
    provider.revoke("notion-ws-acme");
    let mut db = vault.admin().await;
    sqlx::query("UPDATE credential SET access_token_expires_at = now() - interval '1 minute'")
        .execute(&mut db)
        .await
        .expect("expire");
    let (refused, _) = vault.read_token(&ws, &credential).await;

    let code = provider.code_for(account("notion-ws-acme"));
    let (status, body) = reconnect(&vault, &reconnect_body(&ws, &credential, "notion", &code, true)).await;

    assert_eq!((refused, status), (409, 200), "{body}");
    assert_eq!(body["credential_id"], json!(credential));
    assert_eq!(body["account"]["id"], json!("notion-ws-acme"));
    let (read, token) = vault.read_token(&ws, &credential).await;
    assert_eq!(read, 200, "{token}");
    assert!(provider.takes(token["access_token"].as_str().expect("token")));
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM credential")
        .fetch_one(&mut db)
        .await
        .expect("count");
    assert_eq!(
        (rows, &metadata(&vault, &ws, &credential).await["status"]),
        (1, &json!("active"))
    );
}

// fails if: a reconnection that does not ask for the same account refuses another one, or keeps the old account
#[tokio::test]
async fn google_drive_reconnected_with_another_account_takes_it() {
    let (provider, vault) = setup().await;
    let (ws, credential) = connected(&provider, &vault, "google_drive", "ada").await;

    let code = provider.code_for(account("grace"));
    let (status, body) = reconnect(&vault, &reconnect_body(&ws, &credential, "google_drive", &code, false)).await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(
        metadata(&vault, &ws, &credential).await["account"]["id"],
        json!("grace")
    );
}

// fails if: the API's invalidation marks a credential reconnected after the authorization it names, or does not mark
// the one that still holds it
#[tokio::test]
async fn the_api_marks_the_credential_invalid_only_while_it_holds_the_authorization_it_names() {
    let (provider, vault) = setup().await;
    let (ws, credential) = connected(&provider, &vault, "google_drive", "ada").await;
    let first_code = provider.code_for(account("grace"));
    let (_, first) = reconnect(
        &vault,
        &reconnect_body(&ws, &credential, "google_drive", &first_code, false),
    )
    .await;
    let second_code = provider.code_for(account("ada"));
    let (_, second) = reconnect(
        &vault,
        &reconnect_body(&ws, &credential, "google_drive", &second_code, false),
    )
    .await;
    let invalidate = |grant: &Value| json!({ "workspace_id": ws, "credential_id": credential, "grant": grant });

    let (stale, stale_body) = vault
        .post_as("/v1/credentials/invalidate", &invalidate(&first["grant"]), Some(API))
        .await;
    let (still, _) = vault.read_token(&ws, &credential).await;
    let (current, current_body) = vault
        .post_as("/v1/credentials/invalidate", &invalidate(&second["grant"]), Some(API))
        .await;
    let (after, after_body) = vault.read_token(&ws, &credential).await;

    assert_ne!(first["grant"], second["grant"]);
    assert_eq!((stale, &stale_body), (200, &json!({ "invalidated": false })));
    assert_eq!(still, 200);
    assert_eq!((current, &current_body), (200, &json!({ "invalidated": true })));
    assert_eq!((after, after_body["code"].as_str()), (409, Some("credential_invalid")));
}

// fails if: a renewal between the reconnection and the API's invalidation keeps the refused authorization's tokens
// readable, because the invalidation names something the renewal moves
#[tokio::test]
async fn a_renewal_after_the_reconnection_does_not_keep_the_refused_authorization_from_being_invalidated() {
    let (provider, vault) = setup().await;
    let (ws, credential) = connected(&provider, &vault, "google_drive", "ada").await;
    provider.set_expires_in(60);
    let code = provider.code_for(account("grace"));
    let (_, reconnected) = reconnect(&vault, &reconnect_body(&ws, &credential, "google_drive", &code, false)).await;
    provider.set_expires_in(3600);
    let (renewed, _) = vault.read_token(&ws, &credential).await;

    let invalidate = json!({ "workspace_id": ws, "credential_id": credential, "grant": reconnected["grant"] });
    let (status, body) = vault
        .post_as("/v1/credentials/invalidate", &invalidate, Some(API))
        .await;
    let (after, after_body) = vault.read_token(&ws, &credential).await;

    assert_eq!((renewed, provider.refreshes()), (200, 1));
    assert_eq!((status, &body), (200, &json!({ "invalidated": true })));
    assert_eq!((after, after_body["code"].as_str()), (409, Some("credential_invalid")));
}

// fails if: a code the provider refuses changes the credential, or the Connectors may reconnect or invalidate
#[tokio::test]
async fn a_refused_code_keeps_the_credential_and_only_the_api_reconnects_or_invalidates() {
    let (provider, vault) = setup().await;
    let (ws, credential) = connected(&provider, &vault, "notion", "notion-ws-acme").await;
    let (_, before) = vault.read_token(&ws, &credential).await;

    let (refused, refused_body) = reconnect(&vault, &reconnect_body(&ws, &credential, "notion", "forged", true)).await;
    let code = provider.code_for(account("notion-ws-acme"));
    let (by_connectors, _) = vault
        .post_as(
            "/v1/oauth/reconnect",
            &reconnect_body(&ws, &credential, "notion", &code, true),
            Some(CONNECTORS),
        )
        .await;
    let invalidate = json!({ "workspace_id": ws, "credential_id": credential, "grant": 0 });
    let (invalidated, _) = vault
        .post_as("/v1/credentials/invalidate", &invalidate, Some(CONNECTORS))
        .await;

    assert_eq!((refused, refused_body["code"].as_str()), (422, Some("code_refused")));
    assert_eq!((by_connectors, invalidated), (403, 403));
    let (_, after) = vault.read_token(&ws, &credential).await;
    assert_eq!(after["access_token"], before["access_token"]);
}

// fails if: a credential of another workspace is reconnected, or the answer tells it exists
#[tokio::test]
async fn a_credential_of_another_workspace_is_not_found() {
    let (provider, vault) = setup().await;
    let (_, credential) = connected(&provider, &vault, "notion", "notion-ws-acme").await;

    let code = provider.code_for(account("notion-ws-acme"));
    let (status, body) = reconnect(
        &vault,
        &reconnect_body(&workspace(), &credential, "notion", &code, true),
    )
    .await;

    assert_eq!((status, body["code"].as_str()), (404, Some("credential_not_found")));
}
