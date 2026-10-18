#![cfg(test)]
mod common;

use common::{TestVault, connection, workspace};

/// Copies both sealed tokens of `from` over those of `to`, as someone with write access to the database would.
async fn copy_sealed_tokens(vault: &TestVault, from: &str, to: &str) {
    let uuid = |id: &str| id.split_once('_').unwrap().1.parse::<uuid::Uuid>().unwrap();
    let mut db = vault.admin().await;
    sqlx::query(
        "UPDATE credential SET (encrypted_access_token, encrypted_refresh_token) =
           (SELECT encrypted_access_token, encrypted_refresh_token FROM credential WHERE id = $1)
         WHERE id = $2",
    )
    .bind(uuid(from))
    .bind(uuid(to))
    .execute(&mut db)
    .await
    .unwrap();
}

// fails if: a credential sealed for workspace A opens when copied to a row of workspace B (the associated data)
#[tokio::test]
async fn a_credential_of_workspace_a_copied_to_workspace_b_does_not_decrypt() {
    let vault = TestVault::start().await;
    let (a, b) = (workspace(), workspace());
    let from_a = vault.store(&a, &connection(), "access-of-a", "refresh-of-a").await;
    let in_b = vault.store(&b, &connection(), "access-of-b", "refresh-of-b").await;

    copy_sealed_tokens(&vault, &from_a, &in_b).await;
    let (status, body) = vault.read_token(&b, &in_b).await;

    assert_eq!((status, body["code"].as_str()), (500, Some("internal")), "{body}");
    assert!(!body.to_string().contains("access-of-a"));
}

// fails if: a credential sealed for one Connection opens when copied to another Connection of the same workspace
#[tokio::test]
async fn a_credential_copied_to_another_connection_does_not_decrypt() {
    let vault = TestVault::start().await;
    let ws = workspace();
    let first = vault.store(&ws, &connection(), "access-of-first", "refresh").await;
    let second = vault.store(&ws, &connection(), "access-of-second", "refresh").await;

    copy_sealed_tokens(&vault, &first, &second).await;
    let (status, body) = vault.read_token(&ws, &second).await;

    assert_eq!((status, body["code"].as_str()), (500, Some("internal")), "{body}");
    assert!(!body.to_string().contains("access-of-first"));
}
