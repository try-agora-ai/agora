//! The OAuth flow in the vault (#247), against a fake provider on the network and the real Postgres: the
//! authorization address, the exchange of the code with the account, and the renewal of the access token.
#![cfg(test)]

mod common;

use std::time::Duration;

use agora_credentials::config::Providers;
use common::fake_provider::{Account, CLIENT_ID, FakeProvider};
use common::{API, CONNECTORS, TestVault, connection, workspace};
use serde_json::{Value, json};

const SECRET: &str = "fake-client-secret-of-the-test";
const REDIRECT: &str = "http://web.test/api/library/connections/callback";

fn ada() -> Account {
    Account {
        id: "notion-ws-1".to_string(),
        name: "Acme wiki".to_string(),
        email: "agora-admin@acme.test".to_string(),
    }
}

async fn setup() -> (FakeProvider, TestVault) {
    let provider = FakeProvider::start(SECRET).await;
    let vault = TestVault::start_with(provider.providers()).await;
    (provider, vault)
}

/// The authorization address the vault builds, followed to the fake provider: the code it sends back.
async fn authorize(vault: &TestVault, provider: &str) -> (String, reqwest::Url) {
    let (status, body) = vault
        .post_as(
            "/v1/oauth/authorization-url",
            &json!({ "provider": provider, "state": "state-1", "redirect_uri": REDIRECT }),
            Some(API),
        )
        .await;
    assert_eq!(status, 200, "{body}");
    let url = body["authorization_url"]
        .as_str()
        .expect("authorization_url")
        .to_string();
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("client");
    let back = client.get(&url).send().await.expect("authorize");
    assert_eq!(back.status().as_u16(), 303, "the fake provider sends the browser back");
    let location = back.headers()["location"].to_str().expect("location").to_string();
    (url, reqwest::Url::parse(&location).expect("location"))
}

fn param(url: &reqwest::Url, name: &str) -> Option<String> {
    url.query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

async fn connect(vault: &TestVault, ws: &str, conn: &str, provider: &str, code: &str) -> (u16, Value) {
    vault
        .post_as(
            "/v1/oauth/connect",
            &json!({
                "workspace_id": ws,
                "connection_id": conn,
                "provider": provider,
                "code": code,
                "redirect_uri": REDIRECT,
            }),
            Some(API),
        )
        .await
}

/// Connects a Notion Connection and returns the workspace and the credential's id.
async fn connected(provider: &FakeProvider, vault: &TestVault) -> (String, String) {
    let (ws, conn) = (workspace(), connection());
    let code = provider.code_for(ada());
    let (status, body) = connect(vault, &ws, &conn, "notion", &code).await;
    assert_eq!(status, 201, "{body}");
    (ws, body["credential_id"].as_str().expect("credential").to_string())
}

/// Puts the end of the credential's access token in the past, as time would.
async fn expire(vault: &TestVault, credential: &str) {
    let mut db = vault.admin().await;
    sqlx::query("UPDATE credential SET access_token_expires_at = now() - interval '1 minute' WHERE id = $1::uuid")
        .bind(credential.trim_start_matches("credential_"))
        .execute(&mut db)
        .await
        .expect("expire");
}

async fn credential_rows(vault: &TestVault) -> i64 {
    let mut db = vault.admin().await;
    sqlx::query_scalar("SELECT count(*) FROM credential")
        .fetch_one(&mut db)
        .await
        .expect("count")
}

// fails if: a code of either provider is not exchanged for tokens kept with the account that authorized
#[tokio::test]
async fn the_code_of_notion_and_of_google_becomes_a_credential_with_the_account() {
    let (provider, vault) = setup().await;

    for kind in ["notion", "google_drive"] {
        provider.approve_as(ada());
        let (_, back) = authorize(&vault, kind).await;
        assert_eq!(param(&back, "state").as_deref(), Some("state-1"));
        let code = param(&back, "code").expect("code");
        let (ws, conn) = (workspace(), connection());

        let (status, body) = connect(&vault, &ws, &conn, kind, &code).await;
        assert_eq!(status, 201, "{body}");
        assert_eq!(
            body["account"],
            json!({ "id": "notion-ws-1", "name": "Acme wiki", "email": "agora-admin@acme.test" })
        );

        let credential = body["credential_id"].as_str().expect("credential").to_string();
        let one = json!({ "workspace_id": ws, "credential_id": credential });
        let (_, metadata) = vault.post_as("/v1/credentials/metadata", &one, Some(API)).await;
        assert_eq!(
            (
                &metadata["provider"],
                &metadata["connection_id"],
                metadata["has_refresh_token"].as_bool()
            ),
            (&json!(kind), &json!(conn), Some(true))
        );
        let (read, token) = vault.read_token(&ws, &credential).await;
        assert_eq!(read, 200, "{token}");
        assert!(provider.takes(token["access_token"].as_str().expect("token")));
    }
}

// fails if: the address to Google does not ask for drive.readonly, a refresh token and the consent screen
#[tokio::test]
async fn the_address_to_google_asks_for_drive_readonly_offline_and_consent() {
    let (provider, vault) = setup().await;
    provider.approve_as(ada());

    let (url, _) = authorize(&vault, "google_drive").await;
    let url = reqwest::Url::parse(&url).expect("url");

    for (name, value) in [
        ("client_id", CLIENT_ID),
        ("redirect_uri", REDIRECT),
        ("scope", "https://www.googleapis.com/auth/drive.readonly"),
        ("access_type", "offline"),
        ("prompt", "consent"),
        ("state", "state-1"),
    ] {
        assert_eq!(param(&url, name).as_deref(), Some(value), "{name}");
    }
    assert!(!url.as_str().contains(SECRET));
}

// fails if: a code the provider refuses, or a refusal at the provider, leaves a credential behind
#[tokio::test]
async fn a_used_code_is_refused_and_keeps_nothing() {
    let (provider, vault) = setup().await;
    let code = provider.code_for(ada());
    let (first, _) = connect(&vault, &workspace(), &connection(), "notion", &code).await;

    let (again, body) = connect(&vault, &workspace(), &connection(), "notion", &code).await;
    provider.deny_next();
    let (_, back) = authorize(&vault, "notion").await;

    assert_eq!((first, again, body["code"].as_str()), (201, 422, Some("code_refused")));
    assert_eq!(param(&back, "error").as_deref(), Some("access_denied"));
    assert_eq!(credential_rows(&vault).await, 1);
}

// fails if: an access token past its end is handed out as it is, instead of renewed, or the renewed one names another
// grant than the one it was renewed from (#384)
#[tokio::test]
async fn an_expired_access_token_is_renewed_on_the_next_reading() {
    let (provider, vault) = setup().await;
    let (ws, credential) = connected(&provider, &vault).await;
    let (_, before) = vault.read_token(&ws, &credential).await;
    expire(&vault, &credential).await;

    let (status, after) = vault.read_token(&ws, &credential).await;

    assert_eq!(status, 200, "{after}");
    assert_eq!(provider.refreshes(), 1);
    assert_ne!(after["access_token"], before["access_token"]);
    assert_eq!((&before["grant"], &after["grant"]), (&json!(1), &json!(1)));
    assert!(provider.takes(after["access_token"].as_str().expect("token")));
    let (_, again) = vault.read_token(&ws, &credential).await;
    assert_eq!(
        (again["access_token"].clone(), provider.refreshes()),
        (after["access_token"].clone(), 1)
    );
}

// fails if: a token about to end is handed out without renewing it first
#[tokio::test]
async fn a_token_within_five_minutes_of_its_end_is_renewed_and_one_further_is_not() {
    let (provider, vault) = setup().await;
    provider.set_expires_in(5 * 60 + 60);
    let (ws, credential) = connected(&provider, &vault).await;
    vault.read_token(&ws, &credential).await;
    assert_eq!(provider.refreshes(), 0);

    provider.set_expires_in(4 * 60);
    let (ws_soon, soon) = connected(&provider, &vault).await;
    vault.read_token(&ws_soon, &soon).await;

    assert_eq!(provider.refreshes(), 1);
}

// fails if: readers at the same time each renew the token, instead of one renewing and the others waiting for it
#[tokio::test]
async fn readers_at_the_same_time_renew_once() {
    let (provider, vault) = setup().await;
    let (ws, credential) = connected(&provider, &vault).await;
    expire(&vault, &credential).await;
    provider.set_refresh_delay(Duration::from_millis(300));

    let reads = futures_join(&vault, &ws, &credential, 5).await;

    assert_eq!(provider.refreshes(), 1);
    let tokens: Vec<&Value> = reads.iter().map(|(_, body)| &body["access_token"]).collect();
    assert!(reads.iter().all(|(status, _)| *status == 200), "{reads:?}");
    assert!(tokens.windows(2).all(|pair| pair[0] == pair[1]), "{tokens:?}");
}

/// `count` readings of the access token at once.
async fn futures_join(vault: &TestVault, ws: &str, credential: &str, count: usize) -> Vec<(u16, Value)> {
    let handles: Vec<_> = (0..count).map(|_| spawn_read(vault, ws, credential)).collect();
    let mut reads = Vec::new();
    for handle in handles {
        reads.push(handle.await.expect("reader"));
    }
    reads
}

/// A reading of the access token in its own task, to run while the test does something else.
fn spawn_read(vault: &TestVault, ws: &str, credential: &str) -> tokio::task::JoinHandle<(u16, Value)> {
    let (url, ws, credential) = (vault.url.clone(), ws.to_string(), credential.to_string());
    tokio::spawn(async move {
        let response = reqwest::Client::new()
            .post(format!("{url}/v1/credentials/access-token"))
            .bearer_auth(CONNECTORS)
            .json(&json!({ "workspace_id": ws, "credential_id": credential }))
            .send()
            .await
            .expect("read");
        let status = response.status().as_u16();
        (status, response.json::<Value>().await.unwrap_or(Value::Null))
    })
}

/// A replacement by the API: new tokens, without an end, from another account.
fn new_tokens(ws: &str, credential: &str) -> Value {
    json!({
        "workspace_id": ws,
        "credential_id": credential,
        "grant": 1,
        "tokens": { "access_token": "new-access", "refresh_token": "new-refresh", "access_token_expires_at_ms": null },
        "account": { "id": "new-account", "name": null, "email": null },
    })
}

// fails if: a renewal that started before a replacement writes its tokens over the new ones
#[tokio::test]
async fn a_renewal_that_started_before_a_replacement_does_not_overwrite_it() {
    let (provider, vault) = setup().await;
    let (ws, credential) = connected(&provider, &vault).await;
    expire(&vault, &credential).await;
    let mut held = provider.hold_next_refresh();
    let reading = spawn_read(&vault, &ws, &credential);
    held.arrived().await;

    let (replaced, body) = vault
        .post_as("/v1/credentials/replace", &new_tokens(&ws, &credential), Some(API))
        .await;
    assert_eq!(replaced, 200, "{body}");
    held.release();
    let (status, during) = reading.await.expect("reader");

    let (_, after) = vault.read_token(&ws, &credential).await;
    let one = json!({ "workspace_id": ws, "credential_id": credential });
    let (_, metadata) = vault.post_as("/v1/credentials/metadata", &one, Some(API)).await;
    assert_eq!(
        (status, &during["access_token"], &after["access_token"]),
        (200, &json!("new-access"), &json!("new-access"))
    );
    assert_eq!(
        (&metadata["account"]["id"], &metadata["status"]),
        (&json!("new-account"), &json!("active"))
    );
}

// fails if: a renewal refused for the old refresh token, after a replacement, marks the new credential invalid
#[tokio::test]
async fn a_renewal_refused_after_a_replacement_does_not_mark_the_new_credential_invalid() {
    let (provider, vault) = setup().await;
    let (ws, credential) = connected(&provider, &vault).await;
    expire(&vault, &credential).await;
    provider.revoke("notion-ws-1");
    let mut held = provider.hold_next_refresh();
    let reading = spawn_read(&vault, &ws, &credential);
    held.arrived().await;

    let (replaced, body) = vault
        .post_as("/v1/credentials/replace", &new_tokens(&ws, &credential), Some(API))
        .await;
    assert_eq!(replaced, 200, "{body}");
    held.release();
    let (status, _) = reading.await.expect("reader");

    let (_, after) = vault.read_token(&ws, &credential).await;
    assert_eq!((status, &after["access_token"]), (200, &json!("new-access")));
}

// fails if: a refresh token the provider no longer takes leaves the credential active, or it is tried again
#[tokio::test]
async fn a_renewal_refused_with_invalid_grant_marks_the_credential_invalid() {
    let (provider, vault) = setup().await;
    let (ws, credential) = connected(&provider, &vault).await;
    provider.revoke("notion-ws-1");
    expire(&vault, &credential).await;

    let (status, body) = vault.read_token(&ws, &credential).await;
    let (again, _) = vault.read_token(&ws, &credential).await;

    assert_eq!((status, body["code"].as_str()), (409, Some("credential_invalid")));
    assert_eq!((again, provider.refreshes()), (409, 1));
    let one = json!({ "workspace_id": ws, "credential_id": credential });
    let (_, metadata) = vault.post_as("/v1/credentials/metadata", &one, Some(API)).await;
    assert_eq!(metadata["status"], "invalid");
}

// fails if: a provider down for a moment marks the credential invalid, or stops a token that still works
#[tokio::test]
async fn a_provider_down_keeps_the_credential_and_hands_out_a_token_that_still_works() {
    let (provider, vault) = setup().await;
    provider.set_expires_in(60);
    let (ws, credential) = connected(&provider, &vault).await;
    let (_, before) = vault.read_token(&ws, &credential).await;
    assert_eq!(provider.refreshes(), 1, "a token of 60 s is renewed at once");

    provider.fail_next_with(503);
    let (still, kept) = vault.read_token(&ws, &credential).await;
    provider.fail_next_with(503);
    expire(&vault, &credential).await;
    let (down, body) = vault.read_token(&ws, &credential).await;
    let (back, after) = vault.read_token(&ws, &credential).await;

    assert_eq!((still, &kept["access_token"]), (200, &before["access_token"]));
    assert_eq!((down, body["code"].as_str()), (502, Some("provider_unavailable")));
    assert_eq!(back, 200, "{after}");
    assert_ne!(after["access_token"], before["access_token"]);
}

// fails if: the Connectors can run the OAuth flow, or a provider without a client builds an address
#[tokio::test]
async fn only_the_api_runs_the_flow_and_a_provider_without_a_client_is_refused() {
    let (provider, vault) = setup().await;
    let code = provider.code_for(ada());
    let body = json!({
        "workspace_id": workspace(), "connection_id": connection(), "provider": "notion",
        "code": code, "redirect_uri": REDIRECT,
    });
    let (refused, _) = vault.post_as("/v1/oauth/connect", &body, Some(CONNECTORS)).await;

    let bare = TestVault::start_with(Providers::default()).await;
    let address = json!({ "provider": "notion", "state": "s", "redirect_uri": REDIRECT });
    let (missing, problem) = bare.post_as("/v1/oauth/authorization-url", &address, Some(API)).await;

    assert_eq!(refused, 403);
    assert_eq!(
        (missing, problem["code"].as_str()),
        (501, Some("provider_not_configured"))
    );
}
