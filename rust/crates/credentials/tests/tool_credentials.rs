#![cfg(test)]
mod common;

use common::{API, CONNECTORS, RUN_WORKER, TestVault, connection, mcp_store_body, workspace};
use serde_json::json;

// #382: the token of a Tool's Connection, provider `mcp`: the API keeps, replaces and retires it, and only the Run
// Worker reads it.

async fn stored_mcp(vault: &TestVault, ws: &str, token: &str) -> String {
    let (status, body) = vault
        .post_as("/v1/credentials", &mcp_store_body(ws, &connection(), token), Some(API))
        .await;
    assert_eq!(status, 201, "{body}");
    body["credential_id"].as_str().expect("credential id").to_string()
}

// fails if: the Run Worker cannot read a Tool's token, or reads the token of a Connection to Notion
#[tokio::test]
async fn the_run_worker_reads_the_token_of_a_tool_and_is_forbidden_any_other() {
    let vault = TestVault::start().await;
    let ws = workspace();
    let tool = stored_mcp(&vault, &ws, "lin_api_dedicated-account").await;
    let notion = vault.store(&ws, &connection(), "notion-access", "notion-refresh").await;
    let read = |credential: &str| json!({ "workspace_id": ws, "credential_id": credential });

    let (status, token) = vault
        .post_as("/v1/credentials/access-token", &read(&tool), Some(RUN_WORKER))
        .await;
    assert_eq!(
        (status, &token["access_token"]),
        (200, &json!("lin_api_dedicated-account"))
    );

    let (status, problem) = vault
        .post_as("/v1/credentials/access-token", &read(&notion), Some(RUN_WORKER))
        .await;
    assert_eq!((status, problem["code"].as_str()), (403, Some("forbidden")));
    assert!(!problem.to_string().contains("notion-access"), "{problem}");
}

// fails if: the Connectors read the token of a Tool, which is not theirs to use
#[tokio::test]
async fn the_connectors_are_forbidden_the_token_of_a_tool() {
    let vault = TestVault::start().await;
    let ws = workspace();
    let tool = stored_mcp(&vault, &ws, "lin_api_dedicated-account").await;

    let (status, problem) = vault
        .post_as(
            "/v1/credentials/access-token",
            &json!({ "workspace_id": ws, "credential_id": tool }),
            Some(CONNECTORS),
        )
        .await;

    assert_eq!((status, problem["code"].as_str()), (403, Some("forbidden")));
    assert!(!problem.to_string().contains("lin_api"), "{problem}");
}

// fails if: the Run Worker stores, reads the metadata of, replaces or retires a credential, or the API reads a token
#[tokio::test]
async fn the_run_worker_only_reads_and_the_api_never_reads_a_tools_token() {
    let vault = TestVault::start().await;
    let ws = workspace();
    let tool = stored_mcp(&vault, &ws, "lin_api_dedicated-account").await;
    let one = json!({ "workspace_id": ws, "credential_id": tool });
    let replace = json!({
        "workspace_id": ws, "credential_id": tool,
        "tokens": { "access_token": "taken", "refresh_token": null, "access_token_expires_at_ms": null },
        "account": { "id": "x", "name": null, "email": null },
    });

    for (path, body) in [
        ("/v1/credentials", mcp_store_body(&ws, &connection(), "other")),
        ("/v1/credentials/metadata", one.clone()),
        ("/v1/credentials/replace", replace),
        ("/v1/credentials/retire", one.clone()),
    ] {
        let (status, problem) = vault.post_as(path, &body, Some(RUN_WORKER)).await;
        assert_eq!((status, problem["code"].as_str()), (403, Some("forbidden")), "{path}");
    }
    let (status, problem) = vault.post_as("/v1/credentials/access-token", &one, Some(API)).await;
    assert_eq!((status, problem["code"].as_str()), (403, Some("forbidden")));
    assert!(!problem.to_string().contains("lin_api"), "{problem}");
}

// fails if: a Tool's credential is kept with a refresh token or an end, which an `mcp` token never has
#[tokio::test]
async fn a_tools_token_is_kept_alone() {
    let vault = TestVault::start().await;
    let mut body = mcp_store_body(&workspace(), &connection(), "lin_api_dedicated-account");
    body["tokens"]["refresh_token"] = json!("a-refresh-token");

    let (status, problem) = vault.post_as("/v1/credentials", &body, Some(API)).await;

    assert_eq!((status, problem["code"].as_str()), (400, Some("invalid_request")));
}

// fails if: a new token given by the API is not the one the Run Worker reads next, or a retired one is still read
#[tokio::test]
async fn the_api_replaces_and_retires_a_tools_token() {
    let vault = TestVault::start().await;
    let ws = workspace();
    let tool = stored_mcp(&vault, &ws, "lin_api_first").await;
    let one = json!({ "workspace_id": ws, "credential_id": tool });
    let replace = json!({
        "workspace_id": ws, "credential_id": tool,
        "tokens": { "access_token": "lin_api_second", "refresh_token": null, "access_token_expires_at_ms": null },
        "account": { "id": "agora-bot@acme.test", "name": "agora-bot@acme.test", "email": null },
    });

    let (status, _) = vault.post_as("/v1/credentials/replace", &replace, Some(API)).await;
    assert_eq!(status, 200);
    let (_, token) = vault
        .post_as("/v1/credentials/access-token", &one, Some(RUN_WORKER))
        .await;
    assert_eq!(token["access_token"], json!("lin_api_second"));

    let (status, _) = vault.post_as("/v1/credentials/retire", &one, Some(API)).await;
    assert_eq!(status, 200);
    let (status, problem) = vault
        .post_as("/v1/credentials/access-token", &one, Some(RUN_WORKER))
        .await;
    assert_eq!((status, problem["code"].as_str()), (404, Some("credential_not_found")));
}

// fails if: `/replace` puts a refresh token or an end in a Tool's credential, which the Run Worker then tries to renew
// at a provider without OAuth, as the 1st review of #382 reproduced
#[tokio::test]
async fn a_tools_token_is_replaced_alone() {
    let vault = TestVault::start().await;
    let ws = workspace();
    let tool = stored_mcp(&vault, &ws, "lin_api_first").await;
    let replace = |refresh_token: serde_json::Value, expires_at_ms: serde_json::Value| {
        json!({
            "workspace_id": ws, "credential_id": tool,
            "tokens": {
                "access_token": "lin_api_second",
                "refresh_token": refresh_token,
                "access_token_expires_at_ms": expires_at_ms,
            },
            "account": { "id": "agora-bot@acme.test", "name": null, "email": null },
        })
    };

    for body in [
        replace(json!("a-refresh-token"), json!(null)),
        replace(json!(null), json!(1)),
    ] {
        let (status, problem) = vault.post_as("/v1/credentials/replace", &body, Some(API)).await;
        assert_eq!(
            (status, problem["code"].as_str()),
            (400, Some("invalid_request")),
            "{body}"
        );
    }
    let (status, token) = vault
        .post_as(
            "/v1/credentials/access-token",
            &json!({ "workspace_id": ws, "credential_id": tool }),
            Some(RUN_WORKER),
        )
        .await;
    assert_eq!((status, &token["access_token"]), (200, &json!("lin_api_first")));
}
