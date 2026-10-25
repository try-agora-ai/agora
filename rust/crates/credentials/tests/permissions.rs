#![cfg(test)]
mod common;

use common::{API, CONNECTORS, TestVault, connection, store_body, workspace};
use serde_json::json;

// fails if: the API's token reads an access token, which only the Connectors may read
#[tokio::test]
async fn the_apis_token_cannot_read_an_access_token() {
    let vault = TestVault::start().await;
    let ws = workspace();
    let id = vault.store(&ws, &connection(), "secret-access", "secret-refresh").await;

    let (status, problem) = vault
        .post_as(
            "/v1/credentials/access-token",
            &json!({ "workspace_id": ws, "credential_id": id }),
            Some(API),
        )
        .await;

    assert_eq!((status, problem["code"].as_str()), (403, Some("forbidden")));
    assert!(!problem.to_string().contains("secret-access"), "{problem}");
}

// fails if: the Connectors' token stores, reads the metadata of, replaces or retires a credential
#[tokio::test]
async fn the_connectors_token_only_reads_the_access_token() {
    let vault = TestVault::start().await;
    let (ws, conn) = (workspace(), connection());
    let id = vault.store(&ws, &conn, "access", "refresh").await;
    let one = json!({ "workspace_id": ws, "credential_id": id });
    let replace = json!({
        "workspace_id": ws, "credential_id": id, "grant": 1,
        "tokens": { "access_token": "taken", "refresh_token": null, "access_token_expires_at_ms": null },
        "account": { "id": "x", "name": null, "email": null },
    });

    let cases = [
        ("/v1/credentials", store_body(&ws, &connection(), "a", "r")),
        ("/v1/credentials/metadata", one.clone()),
        ("/v1/credentials/replace", replace),
        ("/v1/credentials/retire", one.clone()),
    ];
    for (path, body) in cases {
        let (status, problem) = vault.post_as(path, &body, Some(CONNECTORS)).await;
        assert_eq!((status, problem["code"].as_str()), (403, Some("forbidden")), "{path}");
    }
    let (status, token) = vault
        .post_as("/v1/credentials/access-token", &one, Some(CONNECTORS))
        .await;
    assert_eq!((status, &token["access_token"]), (200, &json!("access")));
}

// fails if: a route answers without a caller's token, or with a wrong one
#[tokio::test]
async fn every_route_but_health_needs_a_callers_token() {
    let vault = TestVault::start().await;
    let body = store_body(&workspace(), &connection(), "access", "refresh");

    let (missing, problem) = vault.post_as("/v1/credentials", &body, None).await;
    let (wrong, _) = vault
        .post_as("/v1/credentials", &body, Some("not-the-token-of-any-service-000000000"))
        .await;
    let (token, _) = vault.post_as("/v1/credentials/access-token", &json!({}), None).await;
    let health = reqwest::get(format!("{}/health", vault.url))
        .await
        .unwrap()
        .status()
        .as_u16();

    assert_eq!((missing, problem["code"].as_str()), (401, Some("unauthorized")));
    assert_eq!((wrong, token, health), (401, 401, 200));
}
