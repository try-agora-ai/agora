//! A member's own account on a Tool's Connection (#673, ADR-0078, the note of ADR-0043), against the fake authorization
//! server of #621 and the real Postgres: the personal authorization with the workspace's client and a new verifier, one
//! credential per person beside the workspace's, the person in the associated data, and the retirement of one account.
#![cfg(test)]

mod common;

use agora_credentials::cipher::{Cipher, CipherError, Context, Field};
use agora_credentials::ids::{ConnectionId, UserId, WorkspaceId};
use common::fake_authorization_server::{FakeAuthorizationServer, Options};
use common::{API, KEY, RUN_WORKER, TestVault, connection, workspace};
use serde_json::{Value, json};

const REDIRECT: &str = "http://web.test/api/library/tools/oauth/callback";

struct Tool {
    server: FakeAuthorizationServer,
    vault: TestVault,
    ws: String,
    conn: String,
    shared: String,
}

fn person() -> String {
    format!("user_{}", uuid::Uuid::now_v7())
}

/// A Tool's Connection the Owner connected by OAuth: the workspace's credential.
async fn tool() -> Tool {
    let server = FakeAuthorizationServer::start(Options::default()).await;
    let vault = TestVault::start_for_mcp(vec![server.host()]).await;
    let (ws, conn) = (workspace(), connection());
    let body = json!({
        "workspace_id": ws, "connection_id": conn, "server_url": server.server_url(),
        "state": "shared", "redirect_uri": REDIRECT,
    });
    let (status, address) = vault.post_as("/v1/mcp/authorization-url", &body, Some(API)).await;
    assert_eq!(status, 200, "{address}");
    let code = server.approve(address["authorization_url"].as_str().unwrap());
    let (status, connected) = exchange(&vault, &ws, &conn, "shared", &code, None).await;
    assert_eq!(status, 201, "{connected}");
    let shared = connected["credential_id"].as_str().unwrap().to_string();
    Tool {
        server,
        vault,
        ws,
        conn,
        shared,
    }
}

async fn exchange(
    vault: &TestVault,
    ws: &str,
    conn: &str,
    state: &str,
    code: &str,
    person: Option<&str>,
) -> (u16, Value) {
    let mut body = json!({
        "workspace_id": ws, "connection_id": conn, "state": state, "code": code, "redirect_uri": REDIRECT,
    });
    if let Some(person) = person {
        body["user_id"] = json!(person);
    }
    vault.post_as("/v1/mcp/connect", &body, Some(API)).await
}

/// The address of `person`'s own authorization on the Tool's Connection.
async fn start_personal(tool: &Tool, person: &str, state: &str) -> (u16, Value) {
    let body = json!({
        "workspace_id": tool.ws, "connection_id": tool.conn, "user_id": person, "state": state,
        "redirect_uri": REDIRECT,
    });
    tool.vault
        .post_as("/v1/mcp/personal-authorization-url", &body, Some(API))
        .await
}

/// `person` connects their own account through the whole flow: their credential's id.
async fn connect_personal(tool: &Tool, person: &str, state: &str) -> String {
    let (status, address) = start_personal(tool, person, state).await;
    assert_eq!(status, 200, "{address}");
    let code = tool.server.approve(address["authorization_url"].as_str().unwrap());
    let (status, body) = exchange(&tool.vault, &tool.ws, &tool.conn, state, &code, Some(person)).await;
    assert_eq!(status, 201, "{body}");
    body["credential_id"].as_str().unwrap().to_string()
}

/// The token as the Run Worker reads it, for `person` or for the workspace.
async fn read(tool: &Tool, credential: &str, person: Option<&str>) -> (u16, Value) {
    let mut body = json!({ "workspace_id": tool.ws, "credential_id": credential });
    if let Some(person) = person {
        body["user_id"] = json!(person);
    }
    tool.vault
        .post_as("/v1/credentials/access-token", &body, Some(RUN_WORKER))
        .await
}

fn query_of(address: &Value) -> std::collections::HashMap<String, String> {
    let url = reqwest::Url::parse(address["authorization_url"].as_str().unwrap()).unwrap();
    url.query_pairs().into_owned().collect()
}

// fails if: a person's authorization registers a client of its own, reuses the workspace's verifier, asks for another
// resource, or its credential is read without the person, by another person, or the other way round
#[tokio::test]
async fn a_member_connects_with_the_workspace_client_and_a_new_verifier_and_only_they_read_it() {
    let tool = tool().await;
    let (alice, bob) = (person(), person());
    let (_, shared_address) = {
        let body = json!({
            "workspace_id": tool.ws, "connection_id": tool.conn, "server_url": tool.server.server_url(),
            "state": "again", "redirect_uri": REDIRECT,
        });
        tool.vault.post_as("/v1/mcp/authorization-url", &body, Some(API)).await
    };

    let (status, address) = start_personal(&tool, &alice, "alice-1").await;
    let code = tool.server.approve(address["authorization_url"].as_str().unwrap());
    let (_, connected) = exchange(&tool.vault, &tool.ws, &tool.conn, "alice-1", &code, Some(&alice)).await;
    let credential = connected["credential_id"].as_str().unwrap().to_string();

    let (personal, shared) = (query_of(&address), query_of(&shared_address));
    assert_eq!(status, 200);
    assert_eq!(tool.server.registrations().len(), 1);
    assert_eq!(
        (personal["client_id"].as_str(), personal["resource"].as_str()),
        (shared["client_id"].as_str(), shared["resource"].as_str())
    );
    assert_ne!(personal["code_challenge"], shared["code_challenge"]);
    assert_eq!(
        tool.server.token_clients(),
        vec!["dynamic-client-1", "dynamic-client-1"]
    );
    assert_eq!(read(&tool, &credential, Some(&alice)).await.0, 200);
    assert_eq!(read(&tool, &credential, None).await.1["code"], "credential_not_found");
    assert_eq!(
        read(&tool, &credential, Some(&bob)).await.1["code"],
        "credential_not_found"
    );
    assert_eq!(
        read(&tool, &tool.shared, Some(&alice)).await.1["code"],
        "credential_not_found"
    );
    assert_eq!(read(&tool, &tool.shared, None).await.0, 200);
}

// fails if: a person's code ends as another person's or as the workspace's, or the workspace's as a person's
#[tokio::test]
async fn a_person_s_authorization_ends_only_as_that_person_s() {
    let tool = tool().await;
    let (alice, bob) = (person(), person());
    let (_, address) = start_personal(&tool, &alice, "alice-1").await;
    let code = tool.server.approve(address["authorization_url"].as_str().unwrap());

    let as_bob = exchange(&tool.vault, &tool.ws, &tool.conn, "alice-1", &code, Some(&bob)).await;

    assert_eq!(as_bob.1["code"], "authorization_not_found");
    let (_, again) = start_personal(&tool, &alice, "alice-2").await;
    let code = tool.server.approve(again["authorization_url"].as_str().unwrap());
    let as_workspace = exchange(&tool.vault, &tool.ws, &tool.conn, "alice-2", &code, None).await;
    assert_eq!(as_workspace.1["code"], "authorization_not_found");
}

// fails if: the unique index lets a person, or the workspace, have two credentials in use on the same Connection, or
// keeps two people from one each (NULL treated as distinct, or the person left out)
#[tokio::test]
async fn one_credential_in_use_per_person_and_one_for_the_workspace() {
    let tool = tool().await;
    let (alice, bob) = (person(), person());
    connect_personal(&tool, &alice, "alice-1").await;
    connect_personal(&tool, &bob, "bob-1").await;

    let (_, address) = start_personal(&tool, &alice, "alice-2").await;
    let code = tool.server.approve(address["authorization_url"].as_str().unwrap());
    let second_alice = exchange(&tool.vault, &tool.ws, &tool.conn, "alice-2", &code, Some(&alice)).await;
    let mut db = tool.vault.admin().await;
    let second_workspace = sqlx::query(
        "INSERT INTO credential (id, workspace_id, connection_id, provider, encrypted_access_token, key_version,
           account_id)
         SELECT gen_random_uuid(), workspace_id, connection_id, provider, encrypted_access_token, key_version, account_id
         FROM credential WHERE user_id IS NULL",
    )
    .execute(&mut db)
    .await;

    assert_eq!(second_alice.1["code"], "credential_exists");
    assert!(
        second_workspace.is_err(),
        "a second credential of the workspace was kept"
    );
    let in_use: i64 = sqlx::query_scalar("SELECT count(*) FROM credential WHERE status <> 'retired'")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(in_use, 3);
}

// fails if: a person's sealed token opens as another person's, as the workspace's, on another Connection or in
// another workspace: the person is in the associated data
#[tokio::test]
async fn a_person_s_token_does_not_open_as_another_s() {
    let tool = tool().await;
    let alice = person();
    let credential = connect_personal(&tool, &alice, "alice-1").await;
    let mut db = tool.vault.admin().await;
    let sealed: Vec<u8> = sqlx::query_scalar("SELECT encrypted_access_token FROM credential WHERE id = $1::uuid")
        .bind(credential.trim_start_matches("credential_"))
        .fetch_one(&mut db)
        .await
        .unwrap();
    let here = Context {
        workspace: WorkspaceId::parse(&tool.ws).unwrap(),
        connection: ConnectionId::parse(&tool.conn).unwrap(),
        person: UserId::parse(&alice),
        field: Field::AccessToken,
    };
    let cipher = Cipher::from_environment_key(&KEY);

    let elsewhere = [
        Context {
            person: Some(UserId::new_v7()),
            ..here
        },
        Context { person: None, ..here },
        Context {
            connection: ConnectionId::new_v7(),
            ..here
        },
        Context {
            workspace: WorkspaceId::new_v7(),
            ..here
        },
    ];

    assert!(cipher.open(1, &sealed, &here).is_ok());
    for context in elsewhere {
        assert_eq!(cipher.open(1, &sealed, &context), Err(CipherError::Open));
    }
}

// fails if: disconnecting a person leaves their tokens, touches another person's or the workspace's, or is done by
// someone else's request; or retiring the workspace's connection leaves the personal accounts in use
#[tokio::test]
async fn disconnecting_wipes_only_that_person_s_tokens_and_the_workspace_s_retires_them_all() {
    let tool = tool().await;
    let (alice, bob) = (person(), person());
    let alices = connect_personal(&tool, &alice, "alice-1").await;
    let bobs = connect_personal(&tool, &bob, "bob-1").await;
    let retire = |credential: &str, person: Option<&str>| {
        let mut body = json!({ "workspace_id": tool.ws, "credential_id": credential });
        if let Some(person) = person {
            body["user_id"] = json!(person);
        }
        body
    };

    let by_bob = tool
        .vault
        .post_as("/v1/credentials/retire", &retire(&alices, Some(&bob)), Some(API))
        .await;
    let by_alice = tool
        .vault
        .post_as("/v1/credentials/retire", &retire(&alices, Some(&alice)), Some(API))
        .await;

    assert_eq!((by_bob.0, by_alice.0), (404, 200));
    assert_eq!(
        read(&tool, &alices, Some(&alice)).await.1["code"],
        "credential_not_found"
    );
    assert_eq!(read(&tool, &bobs, Some(&bob)).await.0, 200);
    assert_eq!(read(&tool, &tool.shared, None).await.0, 200);
    let mut db = tool.vault.admin().await;
    let wiped: bool = sqlx::query_scalar(
        "SELECT encrypted_access_token IS NULL AND encrypted_refresh_token IS NULL FROM credential WHERE id = $1::uuid",
    )
    .bind(alices.trim_start_matches("credential_"))
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert!(wiped);

    let shared = tool
        .vault
        .post_as("/v1/credentials/retire", &retire(&tool.shared, None), Some(API))
        .await;
    assert_eq!(shared.0, 200);
    assert_eq!(read(&tool, &bobs, Some(&bob)).await.1["code"], "credential_not_found");
}

// fails if: a person authorizes on a Connection the workspace has not connected by OAuth, or in another workspace
#[tokio::test]
async fn a_personal_authorization_needs_the_workspace_s_oauth_connection() {
    let tool = tool().await;
    let alice = person();
    // A Connection whose credential came from elsewhere, without the workspace's OAuth client.
    let other = connection();
    tool.vault
        .store(&tool.ws, &other, "notion-access", "notion-refresh")
        .await;
    let keyed = json!({
        "workspace_id": tool.ws, "connection_id": other, "user_id": alice, "state": "x", "redirect_uri": REDIRECT,
    });
    let other_workspace = json!({
        "workspace_id": workspace(), "connection_id": tool.conn, "user_id": alice, "state": "y", "redirect_uri": REDIRECT,
    });

    let unknown = tool
        .vault
        .post_as("/v1/mcp/personal-authorization-url", &keyed, Some(API))
        .await;
    let elsewhere = tool
        .vault
        .post_as("/v1/mcp/personal-authorization-url", &other_workspace, Some(API))
        .await;
    let by_run_worker = tool
        .vault
        .post_as("/v1/mcp/personal-authorization-url", &keyed, Some(RUN_WORKER))
        .await;

    assert_eq!((unknown.0, elsewhere.0, by_run_worker.0), (404, 404, 403));
}

// fails if: a replacement or an invalidation by the API reaches a person's own account: it writes tokens sealed for the
// workspace in their row, reactivates it, answers with its account, or marks it invalid (#673 review, B1 and N1)
#[tokio::test]
async fn a_person_s_account_takes_no_replacement_nor_invalidation() {
    let tool = tool().await;
    let alice = person();
    let alices = connect_personal(&tool, &alice, "alice-1").await;
    let (_, before) = read(&tool, &alices, Some(&alice)).await;
    let replace = json!({
        "workspace_id": tool.ws, "credential_id": alices, "grant": 1,
        "tokens": { "access_token": "workspace-sealed", "refresh_token": null, "access_token_expires_at_ms": null },
        "account": { "id": "someone", "name": null, "email": null },
    });
    let invalidate = json!({ "workspace_id": tool.ws, "credential_id": alices, "grant": 1 });

    let replaced = tool.vault.post_as("/v1/credentials/replace", &replace, Some(API)).await;
    let invalidated = tool
        .vault
        .post_as("/v1/credentials/invalidate", &invalidate, Some(API))
        .await;

    assert_eq!(
        (replaced.0, replaced.1["code"].clone()),
        (404, json!("credential_not_found"))
    );
    assert_eq!(
        (invalidated.0, invalidated.1["invalidated"].clone()),
        (200, json!(false))
    );
    let (status, after) = read(&tool, &alices, Some(&alice)).await;
    assert_eq!((status, &after["access_token"]), (200, &before["access_token"]));
}

// fails if: retiring the workspace's connection leaves a person's authorization started before it to end in an
// account (#673 review, N2)
#[tokio::test]
async fn retiring_the_workspace_s_connection_ends_the_personal_authorizations_started_on_it() {
    let tool = tool().await;
    let alice = person();
    let (_, address) = start_personal(&tool, &alice, "alice-1").await;
    let code = tool.server.approve(address["authorization_url"].as_str().unwrap());
    let retire = json!({ "workspace_id": tool.ws, "credential_id": tool.shared });
    assert_eq!(
        tool.vault.post_as("/v1/credentials/retire", &retire, Some(API)).await.0,
        200
    );

    let ended = exchange(&tool.vault, &tool.ws, &tool.conn, "alice-1", &code, Some(&alice)).await;

    assert_eq!(ended.1["code"], "authorization_not_found");
    let mut db = tool.vault.admin().await;
    let in_use: i64 = sqlx::query_scalar("SELECT count(*) FROM credential WHERE status <> 'retired'")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(in_use, 0);
}

// fails if: a person's authorization that outlived the retirement of the workspace's connection, as one racing it
// would, still ends in an account: the exchange checks the workspace's connection itself (#673 review, N2)
#[tokio::test]
async fn a_personal_exchange_needs_the_workspace_s_connection_in_use() {
    let tool = tool().await;
    let alice = person();
    let (_, address) = start_personal(&tool, &alice, "alice-1").await;
    let code = tool.server.approve(address["authorization_url"].as_str().unwrap());
    // The retirement as it lands between the start and the exchange, without the cleanup of the pending ones.
    let mut db = tool.vault.admin().await;
    sqlx::query("UPDATE credential SET status = 'retired', retired_at = now(), encrypted_access_token = NULL, encrypted_refresh_token = NULL")
        .execute(&mut db)
        .await
        .unwrap();

    let ended = exchange(&tool.vault, &tool.ws, &tool.conn, "alice-1", &code, Some(&alice)).await;

    assert_eq!(ended.1["code"], "authorization_not_found");
    let in_use: i64 = sqlx::query_scalar("SELECT count(*) FROM credential WHERE status <> 'retired'")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(in_use, 0);
}
