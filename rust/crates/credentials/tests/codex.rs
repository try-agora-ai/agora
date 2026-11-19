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

// fails if: the API stores or replaces a subscription's tokens itself, past the device code and the vault's renewal
#[tokio::test]
async fn a_subscription_s_tokens_come_only_from_the_device_code() {
    let (codex, vault) = setup().await;
    let (ws, credential) = connected(&codex, &vault).await;
    let mut stored = common::store_body(&workspace(), &connection(), "given-access", "given-refresh");
    stored["provider"] = json!("openai_codex");

    let (stored_status, _) = vault.post_as("/v1/credentials", &stored, Some(API)).await;
    let (replaced_status, _) = vault
        .post_as(
            "/v1/credentials/replace",
            &json!({
                "workspace_id": ws, "credential_id": credential, "grant": 1,
                "tokens": { "access_token": "given-access", "refresh_token": "given-refresh", "access_token_expires_at_ms": null },
                "account": { "id": "someone-else", "name": null, "email": null },
            }),
            Some(API),
        )
        .await;

    assert_eq!((stored_status, replaced_status), (400, 400));
    assert_eq!(credential_rows(&vault).await, 1);
}

// fails if: a token answer without `expires_in` leaves the access token without an end, so it is never renewed
#[tokio::test]
async fn without_expires_in_the_end_is_read_from_the_access_token() {
    let (codex, vault) = setup().await;
    codex.omit_expires_in();
    codex.set_expires_in(60);
    let (ws, credential) = connected(&codex, &vault).await;

    let (status, token) = read_token_as(&vault, &ws, &credential, RUN_WORKER).await;

    assert_eq!(status, 200, "{token}");
    assert_eq!(
        codex.refreshes(),
        1,
        "a token one minute from its end is renewed before it is handed out"
    );
    assert!(token["access_token_expires_at_ms"].is_i64(), "{token}");
}

// fails if: a grant without a refresh token connects a subscription that cannot be renewed
#[tokio::test]
async fn a_grant_without_a_refresh_token_does_not_connect() {
    let (codex, vault) = setup().await;
    codex.omit_refresh_token();
    let (ws, conn) = (workspace(), connection());
    let authorization = start(&vault, &ws, &conn).await;
    codex.approve(authorization["user_code"].as_str().unwrap(), ada());

    let (status, body) = poll(&vault, &ws, &authorization).await;

    assert_eq!(
        (status, body["code"].as_str()),
        (502, Some("provider_unavailable")),
        "{body}"
    );
    assert_eq!(credential_rows(&vault).await, 0);
}

// fails if: the provider's 401 `refresh_token_invalidated` leaves the subscription active, renewed again on each read
#[tokio::test]
async fn a_refresh_token_the_provider_invalidated_makes_the_subscription_invalid() {
    let (codex, vault) = setup().await;
    let (ws, credential) = connected(&codex, &vault).await;
    near_its_end(&vault, &credential).await;
    codex.revoke_with_401();
    codex.revoke_all();

    let (status, body) = read_token_as(&vault, &ws, &credential, RUN_WORKER).await;

    assert_eq!(
        (status, body["code"].as_str()),
        (409, Some("credential_invalid")),
        "{body}"
    );
}

// fails if: a 429 of the provider ends the flow as denied, or an `expired_token` is read as a refusal
#[tokio::test]
async fn a_rate_limit_keeps_the_flow_and_an_expired_token_expires_it() {
    let (codex, vault) = setup().await;
    let (ws, conn) = (workspace(), connection());
    let authorization = start(&vault, &ws, &conn).await;
    codex.answer_next_poll(429, json!({ "error": { "code": "rate_limit_exceeded" } }));

    assert_eq!(
        poll(&vault, &ws, &authorization).await,
        (200, json!({ "status": "slow_down" }))
    );
    let mut db = vault.admin().await;
    sqlx::query("UPDATE device_authorization SET next_poll_at = now()")
        .execute(&mut db)
        .await
        .expect("time passes");
    codex.approve(authorization["user_code"].as_str().unwrap(), ada());
    assert_eq!(poll(&vault, &ws, &authorization).await.1["status"], "connected");

    let other = start(&vault, &ws, &connection()).await;
    codex.answer_next_poll(400, json!({ "error": "expired_token" }));
    assert_eq!(poll(&vault, &ws, &other).await, (200, json!({ "status": "expired" })));
}

// fails if: while the provider is down, each poll of the API reaches it, faster than its interval
#[tokio::test]
async fn a_provider_down_is_asked_no_faster_than_the_interval() {
    let (codex, vault) = setup().await;
    codex.set_interval("5");
    let (ws, conn) = (workspace(), connection());
    let authorization = start(&vault, &ws, &conn).await;
    codex.answer_next_poll(503, json!({}));

    assert_eq!(poll(&vault, &ws, &authorization).await.0, 502);
    assert_eq!(
        poll(&vault, &ws, &authorization).await,
        (200, json!({ "status": "pending" }))
    );
    assert_eq!(codex.polls(), 1);
}

// fails if: an approval is lost when the exchange of its code meets the provider down
#[tokio::test]
async fn an_approval_survives_an_exchange_that_failed_for_a_moment() {
    let (codex, vault) = setup().await;
    let (ws, conn) = (workspace(), connection());
    let authorization = start(&vault, &ws, &conn).await;
    codex.approve(authorization["user_code"].as_str().unwrap(), ada());
    codex.token_down_next();

    assert_eq!(poll(&vault, &ws, &authorization).await.0, 502);
    let mut db = vault.admin().await;
    sqlx::query("UPDATE device_authorization SET next_poll_at = now()")
        .execute(&mut db)
        .await
        .expect("time passes");
    let (status, body) = poll(&vault, &ws, &authorization).await;

    assert_eq!((status, body["status"].as_str()), (200, Some("connected")), "{body}");
}

// fails if: the code that links the account in the browser is stored in plain text while it still works
#[tokio::test]
async fn the_user_code_is_not_stored_in_plain_text() {
    let (_codex, vault) = setup().await;
    let (ws, conn) = (workspace(), connection());
    let authorization = start(&vault, &ws, &conn).await;
    let user_code = authorization["user_code"].as_str().unwrap();

    let mut db = vault.admin().await;
    let stored: String = sqlx::query_scalar("SELECT row_to_json(d)::text FROM device_authorization d")
        .fetch_one(&mut db)
        .await
        .expect("row");

    assert!(!stored.contains(user_code), "{stored}");
}

// fails if: the database lets a device code of one workspace point at another workspace's credential
#[tokio::test]
async fn a_device_code_cannot_point_at_another_workspace_s_credential() {
    let (codex, vault) = setup().await;
    let (_, credential) = connected(&codex, &vault).await;
    let other = workspace();
    let pending = start(&vault, &other, &connection()).await;

    let mut db = vault.admin().await;
    let linked = sqlx::query(
        "UPDATE device_authorization SET status = 'connected', credential_id = $1::uuid WHERE id = $2::uuid",
    )
    .bind(credential.trim_start_matches("credential_"))
    .bind(
        pending["authorization_id"]
            .as_str()
            .unwrap()
            .trim_start_matches("deviceauth_"),
    )
    .execute(&mut db)
    .await;

    assert!(linked.is_err(), "the cross-workspace link was accepted");
}

// fails if: a 429 of the token endpoint during the exchange spends the approval as a refusal
#[tokio::test]
async fn a_rate_limited_exchange_keeps_the_approval() {
    let (codex, vault) = setup().await;
    let (ws, conn) = (workspace(), connection());
    let authorization = start(&vault, &ws, &conn).await;
    codex.approve(authorization["user_code"].as_str().unwrap(), ada());
    codex.answer_next_token(429, json!({ "error": "rate_limit_exceeded" }));

    assert_eq!(poll(&vault, &ws, &authorization).await.0, 502);
    let mut db = vault.admin().await;
    sqlx::query("UPDATE device_authorization SET next_poll_at = now()")
        .execute(&mut db)
        .await
        .expect("time passes");
    let (status, body) = poll(&vault, &ws, &authorization).await;

    assert_eq!((status, body["status"].as_str()), (200, Some("connected")), "{body}");
    assert_eq!(codex.polls(), 1, "the device code was asked once");
}

// fails if: an explicit refusal or expiry sent with a 403 is read as still pending
#[tokio::test]
async fn an_explicit_refusal_with_a_403_ends_the_flow() {
    let (codex, vault) = setup().await;
    let ws = workspace();
    let denied = start(&vault, &ws, &connection()).await;
    let expired = start(&vault, &ws, &connection()).await;

    codex.answer_next_poll(403, json!({ "error": { "code": "access_denied" } }));
    assert_eq!(poll(&vault, &ws, &denied).await, (200, json!({ "status": "denied" })));
    codex.answer_next_poll(403, json!({ "error": "expired_token" }));
    assert_eq!(poll(&vault, &ws, &expired).await, (200, json!({ "status": "expired" })));
}

// fails if: a poll that waited for the flow's lock longer than the interval leaves the next poll already due
#[tokio::test]
async fn the_next_poll_is_counted_from_the_answer_not_from_the_wait_for_the_lock() {
    let (codex, vault) = setup().await;
    codex.set_interval("1");
    let (ws, conn) = (workspace(), connection());
    let authorization = start(&vault, &ws, &conn).await;
    let mut holder = vault.admin().await;
    sqlx::query("BEGIN").execute(&mut holder).await.expect("begin");
    sqlx::query("SELECT 1 FROM device_authorization FOR UPDATE")
        .execute(&mut holder)
        .await
        .expect("hold the flow");

    let (url, poll_body) = (
        vault.url.clone(),
        json!({ "workspace_id": ws, "authorization_id": authorization["authorization_id"] }),
    );
    let waiting = tokio::spawn(async move {
        reqwest::Client::new()
            .post(format!("{url}/v1/subscriptions/device-authorization/poll"))
            .bearer_auth(API)
            .json(&poll_body)
            .send()
            .await
            .expect("poll")
            .status()
            .as_u16()
    });
    // The barrier: the poll waits on the lock, and its transaction started over an interval ago.
    let mut watcher = vault.admin().await;
    loop {
        let waited: Option<bool> = sqlx::query_scalar(
            "SELECT clock_timestamp() - xact_start > interval '1.5 seconds' FROM pg_stat_activity
             WHERE wait_event_type = 'Lock' AND datname = current_database()",
        )
        .fetch_optional(&mut watcher)
        .await
        .expect("watch");
        if waited == Some(true) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    sqlx::query("COMMIT").execute(&mut holder).await.expect("release");
    assert_eq!(waiting.await.expect("poll"), 200);

    let due: bool = sqlx::query_scalar("SELECT next_poll_at > clock_timestamp() FROM device_authorization")
        .fetch_one(&mut watcher)
        .await
        .expect("next poll");
    assert!(due, "the next poll is already due");
}

// fails if: the approval is kept only inside the transaction that waits on the exchange, so a vault that stops then
// loses it
#[tokio::test]
async fn the_approval_is_kept_before_the_exchange_is_asked() {
    let (codex, vault) = setup().await;
    let (ws, conn) = (workspace(), connection());
    let authorization = start(&vault, &ws, &conn).await;
    codex.approve(authorization["user_code"].as_str().unwrap(), ada());
    let mut held = codex.hold_next_exchange();

    let (url, poll_body) = (
        vault.url.clone(),
        json!({ "workspace_id": ws, "authorization_id": authorization["authorization_id"] }),
    );
    let polling = tokio::spawn(async move {
        reqwest::Client::new()
            .post(format!("{url}/v1/subscriptions/device-authorization/poll"))
            .bearer_auth(API)
            .json(&poll_body)
            .send()
            .await
            .expect("poll")
            .status()
            .as_u16()
    });
    held.arrived().await;
    let mut db = vault.admin().await;
    let kept: bool = sqlx::query_scalar("SELECT encrypted_authorization_code IS NOT NULL FROM device_authorization")
        .fetch_one(&mut db)
        .await
        .expect("row");
    held.release();

    assert!(kept, "the approval was not committed before the exchange");
    assert_eq!(polling.await.expect("poll"), 200);
}

// fails if: two polls at once both exchange the approval within one interval, after the provider rate limited the
// first exchange
#[tokio::test]
async fn polls_at_once_exchange_the_approval_once_per_interval() {
    let (codex, vault) = setup().await;
    codex.set_interval("10");
    let (ws, conn) = (workspace(), connection());
    let authorization = start(&vault, &ws, &conn).await;
    codex.approve(authorization["user_code"].as_str().unwrap(), ada());
    codex.answer_next_token(429, json!({ "error": "rate_limit_exceeded" }));

    let polls: Vec<_> = (0..4)
        .map(|_| {
            let (url, body) = (
                vault.url.clone(),
                json!({ "workspace_id": ws, "authorization_id": authorization["authorization_id"] }),
            );
            tokio::spawn(async move {
                reqwest::Client::new()
                    .post(format!("{url}/v1/subscriptions/device-authorization/poll"))
                    .bearer_auth(API)
                    .json(&body)
                    .send()
                    .await
                    .expect("poll")
                    .status()
                    .as_u16()
            })
        })
        .collect();
    for poll in polls {
        poll.await.expect("poll");
    }

    assert_eq!(
        codex.exchanges(),
        1,
        "the approval was exchanged more than once within the interval"
    );
    assert_eq!(codex.polls(), 1);
}
