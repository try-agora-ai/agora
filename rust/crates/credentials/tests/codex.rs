//! #1165 (ADR-0133): a workspace's ChatGPT subscription (Codex) connected by device code, kept and renewed by the vault.
//! The API starts and follows the flow and never sees a token; only the Run Worker reads the access token.
#![cfg(test)]

mod common;

use agora_credentials::config::Providers;
use common::fake_codex::{Account, FakeCodex};
use common::{API, CONNECTORS, RUN_WORKER, TestVault, connection, workspace};
use serde_json::{Value, json};

async fn setup() -> (FakeCodex, TestVault) {
    let codex = FakeCodex::start().await;
    let vault = TestVault::start_with(Providers {
        openai_codex: Some(codex.client()),
        ..Providers::default()
    })
    .await;
    (codex, vault)
}

fn ada() -> Account {
    Account {
        id: "chatgpt-account-ada".to_string(),
        email: "ada@acme.test".to_string(),
    }
}

async fn start(vault: &TestVault, ws: &str, conn: &str) -> Value {
    let (status, body) = vault
        .post_as(
            "/v1/subscriptions/device-authorization",
            &json!({ "workspace_id": ws, "connection_id": conn, "provider": "openai_codex" }),
            Some(API),
        )
        .await;
    assert_eq!(status, 201, "{body}");
    body
}

async fn poll(vault: &TestVault, ws: &str, authorization: &Value) -> (u16, Value) {
    vault
        .post_as(
            "/v1/subscriptions/device-authorization/poll",
            &json!({ "workspace_id": ws, "authorization_id": authorization["authorization_id"] }),
            Some(API),
        )
        .await
}

async fn read_token_as(vault: &TestVault, ws: &str, credential: &str, token: &str) -> (u16, Value) {
    vault
        .post_as(
            "/v1/credentials/access-token",
            &json!({ "workspace_id": ws, "credential_id": credential }),
            Some(token),
        )
        .await
}

/// Connects a subscription and returns the workspace and the credential's id.
async fn connected(codex: &FakeCodex, vault: &TestVault) -> (String, String) {
    let (ws, conn) = (workspace(), connection());
    let authorization = start(vault, &ws, &conn).await;
    codex.approve(authorization["user_code"].as_str().expect("user code"), ada());
    let (status, body) = poll(vault, &ws, &authorization).await;
    assert_eq!((status, body["status"].as_str()), (200, Some("connected")), "{body}");
    (ws, body["credential_id"].as_str().expect("credential").to_string())
}

/// Puts the end of the credential's access token within the renewal margin, as time would.
async fn near_its_end(vault: &TestVault, credential: &str) {
    let mut db = vault.admin().await;
    sqlx::query("UPDATE credential SET access_token_expires_at = now() + interval '1 minute' WHERE id = $1::uuid")
        .bind(credential.trim_start_matches("credential_"))
        .execute(&mut db)
        .await
        .expect("near its end");
}

async fn credential_rows(vault: &TestVault) -> i64 {
    let mut db = vault.admin().await;
    sqlx::query_scalar("SELECT count(*) FROM credential")
        .fetch_one(&mut db)
        .await
        .expect("count")
}

// fails if: the device code does not end in a credential of the workspace with the ChatGPT account, or the API is
// handed a token
#[tokio::test]
async fn an_approved_device_code_becomes_the_workspace_s_credential_with_the_account() {
    let (codex, vault) = setup().await;
    let (ws, conn) = (workspace(), connection());

    let authorization = start(&vault, &ws, &conn).await;
    assert_eq!(authorization["verification_uri"], format!("{}/codex/device", codex.url));
    assert!(
        authorization["authorization_id"]
            .as_str()
            .unwrap()
            .starts_with("deviceauth_"),
        "{authorization}"
    );
    assert_eq!(authorization["interval_seconds"], 0);
    assert_eq!(
        poll(&vault, &ws, &authorization).await,
        (200, json!({ "status": "pending" }))
    );

    codex.approve(authorization["user_code"].as_str().unwrap(), ada());
    let (status, body) = poll(&vault, &ws, &authorization).await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(body["status"], "connected");
    assert_eq!(
        body["account"],
        json!({ "id": "chatgpt-account-ada", "name": null, "email": "ada@acme.test" })
    );
    assert!(body.get("access_token").is_none(), "{body}");
    let credential = body["credential_id"].as_str().unwrap();
    let (status, metadata) = vault
        .post_as(
            "/v1/credentials/metadata",
            &json!({ "workspace_id": ws, "credential_id": credential }),
            Some(API),
        )
        .await;
    assert_eq!(status, 200, "{metadata}");
    assert_eq!(metadata["provider"], "openai_codex");
    assert_eq!(metadata["connection_id"], conn);
    assert_eq!(metadata["status"], "active");
    assert_eq!(metadata["has_refresh_token"], true);
    let (status, token) = read_token_as(&vault, &ws, credential, RUN_WORKER).await;
    assert_eq!(status, 200, "{token}");
    assert_eq!(token["access_token"].as_str().unwrap().split('.').count(), 3);
}

// fails if: polling a finished flow again asks the provider, or keeps a second credential
#[tokio::test]
async fn a_connected_flow_answers_the_same_credential_without_asking_the_provider() {
    let (codex, vault) = setup().await;
    let (ws, conn) = (workspace(), connection());
    let authorization = start(&vault, &ws, &conn).await;
    codex.approve(authorization["user_code"].as_str().unwrap(), ada());
    let (_, first) = poll(&vault, &ws, &authorization).await;
    let polls = codex.polls();

    let (status, again) = poll(&vault, &ws, &authorization).await;

    assert_eq!((status, &again), (200, &first));
    assert_eq!(codex.polls(), polls);
    assert_eq!(credential_rows(&vault).await, 1);
}

// fails if: a denied flow keeps a credential, or is asked of the provider again
#[tokio::test]
async fn a_denied_device_code_keeps_nothing() {
    let (codex, vault) = setup().await;
    let (ws, conn) = (workspace(), connection());
    let authorization = start(&vault, &ws, &conn).await;
    codex.deny(authorization["user_code"].as_str().unwrap());

    assert_eq!(
        poll(&vault, &ws, &authorization).await,
        (200, json!({ "status": "denied" }))
    );
    let polls = codex.polls();
    assert_eq!(
        poll(&vault, &ws, &authorization).await,
        (200, json!({ "status": "denied" }))
    );
    assert_eq!(codex.polls(), polls);
    assert_eq!(credential_rows(&vault).await, 0);
}

// fails if: a flow past its end is still asked of the provider, or connects
#[tokio::test]
async fn an_expired_device_code_is_not_asked_and_keeps_nothing() {
    let (codex, vault) = setup().await;
    let (ws, conn) = (workspace(), connection());
    let authorization = start(&vault, &ws, &conn).await;
    codex.approve(authorization["user_code"].as_str().unwrap(), ada());
    let mut db = vault.admin().await;
    sqlx::query("UPDATE device_authorization SET expires_at = now() - interval '1 second'")
        .execute(&mut db)
        .await
        .expect("expire");

    assert_eq!(
        poll(&vault, &ws, &authorization).await,
        (200, json!({ "status": "expired" }))
    );
    assert_eq!(codex.polls(), 0);
    assert_eq!(credential_rows(&vault).await, 0);
}

// fails if: the vault asks the provider faster than the interval it gave, or ignores `slow_down`
#[tokio::test]
async fn the_provider_is_asked_no_faster_than_its_interval() {
    let (codex, vault) = setup().await;
    let (ws, conn) = (workspace(), connection());
    codex.set_interval("5");
    let authorization = start(&vault, &ws, &conn).await;
    assert_eq!(authorization["interval_seconds"], 5);

    assert_eq!(
        poll(&vault, &ws, &authorization).await,
        (200, json!({ "status": "pending" }))
    );
    assert_eq!(
        poll(&vault, &ws, &authorization).await,
        (200, json!({ "status": "pending" }))
    );
    assert_eq!(codex.polls(), 1);

    let mut db = vault.admin().await;
    sqlx::query("UPDATE device_authorization SET next_poll_at = now()")
        .execute(&mut db)
        .await
        .expect("time passes");
    codex.slow_down_next();
    let (_, slowed) = poll(&vault, &ws, &authorization).await;
    assert_eq!(slowed, json!({ "status": "slow_down" }));
    let interval: i32 = sqlx::query_scalar("SELECT interval_seconds FROM device_authorization")
        .fetch_one(&mut db)
        .await
        .expect("interval");
    assert_eq!(interval, 10);
}

// fails if: a workspace follows another's flow, or opens another's credential
#[tokio::test]
async fn a_flow_and_its_credential_stay_in_their_workspace() {
    let (codex, vault) = setup().await;
    let (ws, conn) = (workspace(), connection());
    let other = workspace();
    let authorization = start(&vault, &ws, &conn).await;

    assert_eq!(poll(&vault, &other, &authorization).await.0, 404);

    codex.approve(authorization["user_code"].as_str().unwrap(), ada());
    let (_, body) = poll(&vault, &ws, &authorization).await;
    let credential = body["credential_id"].as_str().unwrap();
    assert_eq!(read_token_as(&vault, &other, credential, RUN_WORKER).await.0, 404);
}

// fails if: the API or the Connectors read a subscription's access token, or anyone but the API starts a flow
#[tokio::test]
async fn only_the_run_worker_reads_a_subscription_s_token_and_only_the_api_starts_a_flow() {
    let (codex, vault) = setup().await;
    let (ws, credential) = connected(&codex, &vault).await;

    assert_eq!(read_token_as(&vault, &ws, &credential, API).await.0, 403);
    assert_eq!(read_token_as(&vault, &ws, &credential, CONNECTORS).await.0, 403);
    assert_eq!(read_token_as(&vault, &ws, &credential, RUN_WORKER).await.0, 200);
    for caller in [RUN_WORKER, CONNECTORS] {
        let (status, _) = vault
            .post_as(
                "/v1/subscriptions/device-authorization",
                &json!({ "workspace_id": ws, "connection_id": connection(), "provider": "openai_codex" }),
                Some(caller),
            )
            .await;
        assert_eq!(status, 403);
    }
}

// fails if: two Runs at once with the token near its end renew twice, and the second renewal, with the rotated
// refresh token, marks the subscription invalid
#[tokio::test]
async fn readers_at_the_same_time_renew_a_subscription_once() {
    let (codex, vault) = setup().await;
    let (ws, credential) = connected(&codex, &vault).await;
    near_its_end(&vault, &credential).await;
    let mut held = codex.hold_next_refresh();

    let readers: Vec<_> = (0..4)
        .map(|_| {
            let (url, ws, credential) = (vault.url.clone(), ws.clone(), credential.clone());
            tokio::spawn(async move {
                let response = reqwest::Client::new()
                    .post(format!("{url}/v1/credentials/access-token"))
                    .bearer_auth(RUN_WORKER)
                    .json(&json!({ "workspace_id": ws, "credential_id": credential }))
                    .send()
                    .await
                    .expect("read");
                (
                    response.status().as_u16(),
                    response.json::<Value>().await.unwrap_or(Value::Null),
                )
            })
        })
        .collect();
    held.arrived().await;
    held.release();
    let mut reads = Vec::new();
    for reader in readers {
        reads.push(reader.await.expect("reader"));
    }

    assert_eq!(codex.refreshes(), 1);
    assert!(reads.iter().all(|(status, _)| *status == 200), "{reads:?}");
    let tokens: Vec<&Value> = reads.iter().map(|(_, body)| &body["access_token"]).collect();
    assert!(tokens.windows(2).all(|pair| pair[0] == pair[1]), "{tokens:?}");
}

// fails if: a refresh token the person revoked leaves the subscription active
#[tokio::test]
async fn a_revoked_subscription_becomes_invalid() {
    let (codex, vault) = setup().await;
    let (ws, credential) = connected(&codex, &vault).await;
    near_its_end(&vault, &credential).await;
    codex.revoke_all();

    let (status, body) = read_token_as(&vault, &ws, &credential, RUN_WORKER).await;

    assert_eq!(status, 409, "{body}");
    assert_eq!(body["code"], "credential_invalid");
    let (_, metadata) = vault
        .post_as(
            "/v1/credentials/metadata",
            &json!({ "workspace_id": ws, "credential_id": credential }),
            Some(API),
        )
        .await;
    assert_eq!(metadata["status"], "invalid");
}

// fails if: a vault without the Codex client starts a flow instead of saying it has none
#[tokio::test]
async fn a_vault_without_the_codex_client_refuses_the_flow() {
    let vault = TestVault::start().await;

    let (status, body) = vault
        .post_as(
            "/v1/subscriptions/device-authorization",
            &json!({ "workspace_id": workspace(), "connection_id": connection(), "provider": "openai_codex" }),
            Some(API),
        )
        .await;

    assert_eq!(
        (status, body["code"].as_str()),
        (501, Some("provider_not_configured")),
        "{body}"
    );
}
