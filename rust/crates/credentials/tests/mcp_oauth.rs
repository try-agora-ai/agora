//! The authorization of a remote MCP server in the vault (#621), against a fake authorization server on the network
//! and the real Postgres: discovery, the client per issuer and the address with PKCE and the resource.
#![cfg(test)]

mod common;

use common::fake_authorization_server::{FakeAuthorizationServer, MetadataAt, Options};
use common::{API, RUN_WORKER, TestVault, connection, workspace};
use serde_json::{Value, json};

const REDIRECT: &str = "http://web.test/api/library/tools/callback";

fn body(workspace: &str, server_url: &str, state: &str) -> Value {
    json!({
        "workspace_id": workspace, "connection_id": connection(), "server_url": server_url,
        "state": state, "redirect_uri": REDIRECT,
    })
}

async fn address(vault: &TestVault, body: &Value) -> Vec<(String, String)> {
    let (status, answer) = vault.post_as("/v1/mcp/authorization-url", body, Some(API)).await;
    assert_eq!(status, 200, "{answer}");
    let url = reqwest::Url::parse(answer["authorization_url"].as_str().unwrap()).unwrap();
    url.query_pairs()
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect()
}

fn param<'a>(query: &'a [(String, String)], name: &str) -> &'a str {
    query
        .iter()
        .find(|(key, _)| key == name)
        .map_or("", |(_, value)| value.as_str())
}

// fails if: each authorization registers a client again, a workspace uses another's client, or the address lacks the
// state, the S256 challenge, the resource or the scopes the server supports
#[tokio::test]
async fn the_first_authorization_registers_a_client_the_next_reuses_it_with_pkce_and_the_resource() {
    let server = FakeAuthorizationServer::start(Options::default()).await;
    let vault = TestVault::start_for_mcp(vec![server.host()]).await;
    let ws = workspace();

    let first = address(&vault, &body(&ws, &server.server_url(), "state-1")).await;
    let second = address(&vault, &body(&ws, &server.server_url(), "state-2")).await;

    let registrations = server.registrations();
    assert_eq!(registrations.len(), 1);
    assert_eq!(registrations[0]["redirect_uris"], json!([REDIRECT]));
    assert_eq!(
        registrations[0]["grant_types"],
        json!(["authorization_code", "refresh_token"])
    );
    let names: Vec<&str> = first.iter().map(|(key, _)| key.as_str()).collect();
    assert_eq!(
        names,
        vec![
            "response_type",
            "client_id",
            "redirect_uri",
            "state",
            "code_challenge",
            "code_challenge_method",
            "resource",
            "scope"
        ]
    );
    assert_eq!(param(&first, "response_type"), "code");
    assert_eq!(param(&first, "client_id"), "dynamic-client-1");
    assert_eq!(param(&second, "client_id"), "dynamic-client-1");
    assert_eq!(param(&first, "redirect_uri"), REDIRECT);
    assert_eq!(param(&first, "state"), "state-1");
    assert_eq!(param(&first, "code_challenge_method"), "S256");
    assert_eq!(param(&first, "resource"), server.server_url());
    assert_eq!(param(&first, "scope"), "read write");
    let challenge = param(&first, "code_challenge");
    assert_eq!(challenge.len(), 43, "{challenge}");
    assert!(
        challenge
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'),
        "{challenge}"
    );
    assert_ne!(challenge, param(&second, "code_challenge"));

    let other = address(&vault, &body(&workspace(), &server.server_url(), "state-3")).await;
    assert_eq!(param(&other, "client_id"), "dynamic-client-2");
    assert_eq!(server.registrations().len(), 2);
}

// fails if: a client of the catalog is replaced by a dynamic registration
#[tokio::test]
async fn a_client_of_the_catalog_is_used_without_registering_one() {
    let server = FakeAuthorizationServer::start(Options::default()).await;
    let vault = TestVault::start_for_mcp(vec![server.host()]).await;
    let mut request = body(&workspace(), &server.server_url(), "state-1");
    request["client"] = json!({
        "client_id": "catalog-client", "client_secret": "catalog-secret",
        "token_endpoint_auth_method": "client_secret_post", "issuer": server.url,
    });

    let query = address(&vault, &request).await;

    assert_eq!(param(&query, "client_id"), "catalog-client");
    assert!(server.registrations().is_empty());
}

// fails if: a server without dynamic registration gets an address with no client, or one without S256 gets one at all
#[tokio::test]
async fn without_registration_or_s256_there_is_no_address() {
    let without_registration = FakeAuthorizationServer::start(Options {
        registration_endpoint: Some(String::new()),
        ..Options::default()
    })
    .await;
    let without_s256 = FakeAuthorizationServer::start(Options {
        without_s256: true,
        ..Options::default()
    })
    .await;
    let vault = TestVault::start_for_mcp(vec![without_registration.host(), without_s256.host()]).await;
    let ws = workspace();

    let (status, answer) = vault
        .post_as(
            "/v1/mcp/authorization-url",
            &body(&ws, &without_registration.server_url(), "s"),
            Some(API),
        )
        .await;
    assert_eq!(
        (status, answer["code"].clone()),
        (422, json!("registration_unavailable"))
    );
    let (status, answer) = vault
        .post_as(
            "/v1/mcp/authorization-url",
            &body(&ws, &without_s256.server_url(), "s"),
            Some(API),
        )
        .await;
    assert_eq!((status, answer["code"].clone()), (502, json!("provider_unavailable")));
    assert!(without_s256.registrations().is_empty());
}

// fails if: the discovery calls a private address, the cloud's metadata, plain HTTP, localhost or an address with a
// user in it, whether the Owner wrote it or the server's metadata named it
#[tokio::test]
async fn private_and_cloud_metadata_addresses_are_refused_in_the_discovery() {
    let vault = TestVault::start_for_mcp(Vec::new()).await;
    let ws = workspace();
    for server_url in [
        "https://127.0.0.1/mcp",
        "https://169.254.169.254/latest/meta-data",
        "https://10.1.2.3/mcp",
        "https://192.168.0.10/mcp",
        "https://[::1]/mcp",
        "https://[::ffff:169.254.169.254]/mcp",
        "https://[fd00::1]/mcp",
        "https://localhost/mcp",
        "https://metadata.localhost/mcp",
        "http://mcp.example.com/mcp",
        "https://user:password@mcp.example.com/mcp",
        "not an address",
    ] {
        let (status, answer) = vault
            .post_as("/v1/mcp/authorization-url", &body(&ws, server_url, "s"), Some(API))
            .await;
        assert_eq!(
            (status, answer["code"].clone()),
            (422, json!("server_address_refused")),
            "{server_url}"
        );
    }

    for options in [
        Options {
            authorization_server: Some("https://169.254.169.254".to_string()),
            ..Options::default()
        },
        Options {
            registration_endpoint: Some("https://10.0.0.1/register".to_string()),
            ..Options::default()
        },
    ] {
        let server = FakeAuthorizationServer::start(options).await;
        let vault = TestVault::start_for_mcp(vec![server.host()]).await;
        let (status, answer) = vault
            .post_as(
                "/v1/mcp/authorization-url",
                &body(&ws, &server.server_url(), "s"),
                Some(API),
            )
            .await;
        assert_eq!((status, answer["code"].clone()), (422, json!("server_address_refused")));
        assert!(server.registrations().is_empty());
    }
}

// fails if: a service other than the API starts an authorization
#[tokio::test]
async fn only_the_api_starts_an_authorization() {
    let vault = TestVault::start_for_mcp(Vec::new()).await;

    let (status, answer) = vault
        .post_as(
            "/v1/mcp/authorization-url",
            &body(&workspace(), "https://mcp.example.com/mcp", "s"),
            Some(RUN_WORKER),
        )
        .await;

    assert_eq!((status, answer["code"].clone()), (403, json!("forbidden")));
}

// fails if: the vault reads an answer of any size from a server, or keeps a client id of any length (#621 review)
#[tokio::test]
async fn an_answer_too_large_or_a_client_id_too_long_is_refused() {
    let large = FakeAuthorizationServer::start(Options {
        metadata_padding: 70 * 1024,
        ..Options::default()
    })
    .await;
    let long_id = FakeAuthorizationServer::start(Options {
        client_id_length: Some(2048),
        ..Options::default()
    })
    .await;
    let vault = TestVault::start_for_mcp(vec![large.host(), long_id.host()]).await;
    let ws = workspace();

    for server in [&large, &long_id] {
        let (status, answer) = vault
            .post_as(
                "/v1/mcp/authorization-url",
                &body(&ws, &server.server_url(), "s"),
                Some(API),
            )
            .await;
        assert_eq!((status, answer["code"].clone()), (502, json!("provider_unavailable")));
    }
    assert!(large.registrations().is_empty());
    let mut db = vault.admin().await;
    let kept: i64 = sqlx::query_scalar("SELECT count(*) FROM oauth_client")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(kept, 0);
}

// fails if: a state used again in the same workspace is an internal error instead of a refusal of the request
#[tokio::test]
async fn a_state_used_again_in_the_workspace_is_refused() {
    let server = FakeAuthorizationServer::start(Options::default()).await;
    let vault = TestVault::start_for_mcp(vec![server.host()]).await;
    let ws = workspace();
    address(&vault, &body(&ws, &server.server_url(), "state-1")).await;

    let (status, answer) = vault
        .post_as(
            "/v1/mcp/authorization-url",
            &body(&ws, &server.server_url(), "state-1"),
            Some(API),
        )
        .await;

    assert_eq!((status, answer["code"].clone()), (400, json!("invalid_request")));
    address(&vault, &body(&workspace(), &server.server_url(), "state-1")).await;
}

// fails if: the discovery ignores the metadata the server's 401 names, or stops at a 401, 403 or 405 at the address
// with the path instead of trying the root (RFC 9728)
#[tokio::test]
async fn the_discovery_follows_the_server_s_hint_and_falls_back_to_the_root() {
    for metadata_at in [
        MetadataAt::Header,
        MetadataAt::RootAfter(401),
        MetadataAt::RootAfter(403),
        MetadataAt::RootAfter(405),
    ] {
        let server = FakeAuthorizationServer::start(Options {
            metadata_at,
            ..Options::default()
        })
        .await;
        let vault = TestVault::start_for_mcp(vec![server.host()]).await;

        let query = address(&vault, &body(&workspace(), &server.server_url(), "s")).await;

        assert_eq!(param(&query, "resource"), server.server_url());
    }
}
