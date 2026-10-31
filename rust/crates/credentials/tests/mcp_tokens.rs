//! The tokens of a remote MCP server in the vault (#628), against the fake authorization server of #621 and the real
//! Postgres: the exchange of the code with PKCE and the resource, the renewal under the credential's lock,
//! `invalid_grant`, and the retirement that wipes the tokens.
#![cfg(test)]

mod common;

use std::time::Duration;

use common::fake_authorization_server::{FakeAuthorizationServer, Options, TokenKind};
use common::{API, RUN_WORKER, TestVault, connection, workspace};
use serde_json::{Value, json};

const REDIRECT: &str = "http://web.test/api/library/tools/callback";

async fn setup(options: Options) -> (FakeAuthorizationServer, TestVault) {
    let server = FakeAuthorizationServer::start(options).await;
    let vault = TestVault::start_for_mcp(vec![server.host()]).await;
    (server, vault)
}

/// Starts an authorization and returns the address the vault built.
async fn start(vault: &TestVault, server: &FakeAuthorizationServer, ws: &str, conn: &str, state: &str) -> String {
    let (status, body) = vault
        .post_as(
            "/v1/mcp/authorization-url",
            &start_body(server, ws, conn, state),
            Some(API),
        )
        .await;
    assert_eq!(status, 200, "{body}");
    body["authorization_url"].as_str().expect("address").to_string()
}

fn start_body(server: &FakeAuthorizationServer, ws: &str, conn: &str, state: &str) -> Value {
    json!({
        "workspace_id": ws, "connection_id": conn, "server_url": server.server_url(),
        "state": state, "redirect_uri": REDIRECT,
    })
}

async fn connect(vault: &TestVault, ws: &str, conn: &str, state: &str, code: &str) -> (u16, Value) {
    let body = json!({
        "workspace_id": ws, "connection_id": conn, "state": state, "code": code, "redirect_uri": REDIRECT,
    });
    vault.post_as("/v1/mcp/connect", &body, Some(API)).await
}

/// Connects a Connection through the whole flow and returns the workspace and the credential's id.
async fn connected(server: &FakeAuthorizationServer, vault: &TestVault) -> (String, String) {
    let (ws, conn) = (workspace(), connection());
    let address = start(vault, server, &ws, &conn, "state-1").await;
    let (status, body) = connect(vault, &ws, &conn, "state-1", &server.approve(&address)).await;
    assert_eq!(status, 201, "{body}");
    (ws, body["credential_id"].as_str().expect("credential").to_string())
}

/// The token as the Run Worker reads it.
async fn read(vault: &TestVault, ws: &str, credential: &str) -> (u16, Value) {
    let body = json!({ "workspace_id": ws, "credential_id": credential });
    vault
        .post_as("/v1/credentials/access-token", &body, Some(RUN_WORKER))
        .await
}

async fn expire(vault: &TestVault, credential: &str) {
    let mut db = vault.admin().await;
    sqlx::query("UPDATE credential SET access_token_expires_at = now() - interval '1 minute' WHERE id = $1::uuid")
        .bind(credential.trim_start_matches("credential_"))
        .execute(&mut db)
        .await
        .expect("expire");
}

// fails if: the code is not exchanged with the verifier, the resource and the client of the authorization, or the
// credential has no refresh token, or the token read is not the one the server gave
#[tokio::test]
async fn the_code_becomes_an_mcp_credential_the_run_worker_reads() {
    let (server, vault) = setup(Options::default()).await;

    let (ws, credential) = connected(&server, &vault).await;

    assert_eq!(server.token_clients(), vec!["dynamic-client-1"]);
    let (status, token) = read(&vault, &ws, &credential).await;
    assert_eq!((status, token["access_token"].clone()), (200, json!("access-2")));
    let body = json!({ "workspace_id": ws, "credential_id": credential });
    let (_, metadata) = vault.post_as("/v1/credentials/metadata", &body, Some(API)).await;
    assert_eq!(
        (metadata["provider"].clone(), metadata["has_refresh_token"].clone()),
        (json!("mcp"), json!(true))
    );
}

// fails if: a code is taken with the verifier of another challenge, a state is used twice or by another Connection,
// or an expired authorization still exchanges its code
#[tokio::test]
async fn a_wrong_verifier_a_used_state_and_an_expired_authorization_are_refused() {
    let (server, vault) = setup(Options::default()).await;
    let (ws, conn) = (workspace(), connection());

    let address = start(&vault, &server, &ws, &conn, "state-1").await;
    let wrong = server.approve_with("challenge-of-another-verifier", REDIRECT);
    assert_eq!(
        connect(&vault, &ws, &conn, "state-1", &wrong).await.1["code"],
        "code_refused"
    );
    let code = server.approve(&address);
    assert_eq!(
        connect(&vault, &ws, &conn, "state-1", &code).await.0,
        404,
        "the state was used"
    );

    let address = start(&vault, &server, &ws, &conn, "state-2").await;
    let code = server.approve(&address);
    let (status, body) = connect(&vault, &ws, &connection(), "state-2", &code).await;
    assert_eq!((status, body["code"].clone()), (404, json!("authorization_not_found")));

    let address = start(&vault, &server, &ws, &conn, "state-3").await;
    let mut db = vault.admin().await;
    sqlx::query("UPDATE oauth_authorization SET expires_at = now() - interval '1 minute'")
        .execute(&mut db)
        .await
        .unwrap();
    let (status, _) = connect(&vault, &ws, &conn, "state-3", &server.approve(&address)).await;
    assert_eq!(status, 404);
    start(&vault, &server, &ws, &conn, "state-4").await;
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM oauth_authorization WHERE expires_at < now()")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(left, 0, "the expired authorizations of the workspace are deleted");
}

// fails if: a token whose audience is another server's, or a JWT without an audience, is kept (ADR-0077)
#[tokio::test]
async fn a_token_for_another_resource_or_without_an_audience_is_refused() {
    for (kind, kept) in [
        (TokenKind::Jwt(None), false),
        (TokenKind::Jwt(Some("https://other.example/mcp".to_string())), false),
        (TokenKind::JwtForThisServer, true),
    ] {
        let (server, vault) = setup(Options {
            token_kind: kind,
            ..Options::default()
        })
        .await;
        let (ws, conn) = (workspace(), connection());
        let address = start(&vault, &server, &ws, &conn, "state-1").await;

        let (status, body) = connect(&vault, &ws, &conn, "state-1", &server.approve(&address)).await;

        let expected = if kept {
            (201, Value::Null)
        } else {
            (422, json!("code_refused"))
        };
        assert_eq!((status, body["code"].clone()), expected, "{body}");
    }
}

// fails if: an authorization started with the registered client is exchanged with the catalog's that replaced it, or
// a catalog client is used with an issuer other than the one the catalog names
#[tokio::test]
async fn an_authorization_keeps_the_client_it_started_with_and_a_catalog_client_its_issuer() {
    let (server, vault) = setup(Options::default()).await;
    let ws = workspace();
    let (first, second) = (connection(), connection());
    let registered = start(&vault, &server, &ws, &first, "state-1").await;
    let mut catalog = start_body(&server, &ws, &second, "state-2");
    catalog["client"] = json!({
        "client_id": "catalog-client", "client_secret": "catalog-secret",
        "token_endpoint_auth_method": "client_secret_post", "issuer": server.url,
    });
    let (status, body) = vault.post_as("/v1/mcp/authorization-url", &catalog, Some(API)).await;
    assert_eq!(status, 200, "{body}");
    let from_catalog = body["authorization_url"].as_str().unwrap().to_string();

    assert_eq!(
        connect(&vault, &ws, &first, "state-1", &server.approve(&registered))
            .await
            .0,
        201
    );
    assert_eq!(
        connect(&vault, &ws, &second, "state-2", &server.approve(&from_catalog))
            .await
            .0,
        201
    );

    assert_eq!(server.token_clients(), vec!["dynamic-client-1", "catalog-client"]);
    catalog["state"] = json!("state-3");
    catalog["client"]["issuer"] = json!("https://issuer.other.example");
    let (status, body) = vault.post_as("/v1/mcp/authorization-url", &catalog, Some(API)).await;
    assert_eq!((status, body["code"].clone()), (400, json!("invalid_request")));
}

// fails if: readers of an expired token at the same time renew it more than once, or get different tokens
#[tokio::test]
async fn readers_of_an_expired_token_at_the_same_time_renew_it_once() {
    let (server, vault) = setup(Options::default()).await;
    let (ws, credential) = connected(&server, &vault).await;
    expire(&vault, &credential).await;
    server.set_refresh_delay(Duration::from_millis(300));

    let reads: Vec<_> = (0..5)
        .map(|_| {
            let (url, ws, credential) = (vault.url.clone(), ws.clone(), credential.clone());
            tokio::spawn(async move {
                let response = reqwest::Client::new()
                    .post(format!("{url}/v1/credentials/access-token"))
                    .bearer_auth(RUN_WORKER)
                    .json(&json!({ "workspace_id": ws, "credential_id": credential }))
                    .send()
                    .await
                    .unwrap();
                (response.status().as_u16(), response.json::<Value>().await.unwrap())
            })
        })
        .collect();
    let mut tokens = Vec::new();
    for read in reads {
        let (status, body) = read.await.unwrap();
        assert_eq!(status, 200, "{body}");
        tokens.push(body["access_token"].clone());
    }

    assert_eq!(server.refreshes(), 1);
    assert!(tokens.iter().all(|token| *token == json!("access-3")), "{tokens:?}");
}

// fails if: a refresh token the server no longer takes leaves the credential readable, or is tried again
#[tokio::test]
async fn invalid_grant_marks_the_credential_invalid() {
    let (server, vault) = setup(Options::default()).await;
    let (ws, credential) = connected(&server, &vault).await;
    server.revoke();
    expire(&vault, &credential).await;

    let (status, body) = read(&vault, &ws, &credential).await;
    let (again, _) = read(&vault, &ws, &credential).await;

    assert_eq!((status, body["code"].clone()), (409, json!("credential_invalid")));
    assert_eq!((again, server.refreshes()), (409, 1));
}

// fails if: retiring a credential, of an MCP server or of a source, leaves its sealed tokens in the row, drops the row,
// or leaves anything readable (ADR-0077, ADR-0043)
#[tokio::test]
async fn retiring_wipes_the_tokens_and_keeps_the_row() {
    let (server, vault) = setup(Options::default()).await;
    let (ws, mcp) = connected(&server, &vault).await;
    let notion = vault.store(&ws, &connection(), "notion-access", "notion-refresh").await;

    for credential in [&mcp, &notion] {
        let body = json!({ "workspace_id": ws, "credential_id": credential });
        assert_eq!(vault.post_as("/v1/credentials/retire", &body, Some(API)).await.0, 200);
        assert_eq!(read(&vault, &ws, credential).await.1["code"], "credential_not_found");
        assert_eq!(
            vault.read_token(&ws, credential).await.1["code"],
            "credential_not_found"
        );
        let (status, _) = vault.post_as("/v1/credentials/metadata", &body, Some(API)).await;
        assert_eq!(status, 404);
    }
    let mut db = vault.admin().await;
    let rows: Vec<(String, bool, bool)> = sqlx::query_as(
        "SELECT status, encrypted_access_token IS NULL, encrypted_refresh_token IS NULL FROM credential ORDER BY id",
    )
    .fetch_all(&mut db)
    .await
    .unwrap();
    assert_eq!(
        rows,
        vec![("retired".to_string(), true, true), ("retired".to_string(), true, true)]
    );
}

// fails if: a server that names the issuer of another Tool gets that Tool's client, the catalog's or the registered
// one, instead of a client of its own; or a request without a catalog client reuses the catalog's (#628 review)
#[tokio::test]
async fn a_server_naming_another_tool_s_issuer_gets_a_client_of_its_own() {
    let issuer = FakeAuthorizationServer::start(Options::default()).await;
    let hostile = FakeAuthorizationServer::start(Options {
        authorization_server: Some(issuer.url.clone()),
        ..Options::default()
    })
    .await;
    let vault = TestVault::start_for_mcp(vec![issuer.host(), hostile.host()]).await;
    let ws = workspace();
    let client_of = |address: String| {
        let url = reqwest::Url::parse(&address).unwrap();
        url.query_pairs()
            .find(|(key, _)| key == "client_id")
            .unwrap()
            .1
            .into_owned()
    };
    let mut catalog = start_body(&issuer, &ws, &connection(), "state-1");
    catalog["client"] = json!({
        "client_id": "catalog-client", "client_secret": "catalog-secret",
        "token_endpoint_auth_method": "client_secret_post", "issuer": issuer.url,
    });
    let (status, body) = vault.post_as("/v1/mcp/authorization-url", &catalog, Some(API)).await;
    assert_eq!(status, 200, "{body}");

    let of_hostile = client_of(start(&vault, &hostile, &ws, &connection(), "state-2").await);
    let of_tool_without_catalog = client_of(start(&vault, &issuer, &ws, &connection(), "state-3").await);
    let of_hostile_again = client_of(start(&vault, &hostile, &ws, &connection(), "state-4").await);

    assert_eq!(
        (
            of_hostile.as_str(),
            of_tool_without_catalog.as_str(),
            of_hostile_again.as_str()
        ),
        ("dynamic-client-1", "dynamic-client-2", "dynamic-client-1")
    );
}

// fails if: the client id and secret go in Basic authentication without being form-urlencoded (RFC 6749 §2.3.1), so a
// secret with ':' or '%' reaches the server as another one
#[tokio::test]
async fn a_client_secret_in_basic_authentication_is_form_urlencoded() {
    let (server, vault) = setup(Options::default()).await;
    let (ws, conn) = (workspace(), connection());
    let mut catalog = start_body(&server, &ws, &conn, "state-1");
    catalog["client"] = json!({
        "client_id": "catalog client:1", "client_secret": "se:cr%et+1",
        "token_endpoint_auth_method": "client_secret_basic", "issuer": server.url,
    });
    let (_, body) = vault.post_as("/v1/mcp/authorization-url", &catalog, Some(API)).await;
    let code = server.approve(body["authorization_url"].as_str().unwrap());

    assert_eq!(connect(&vault, &ws, &conn, "state-1", &code).await.0, 201);

    assert_eq!(server.token_clients(), vec!["catalog client:1"]);
    assert_eq!(server.token_secrets(), vec![Some("se:cr%et+1".to_string())]);
}
