#![cfg(test)]
mod common;

use std::time::Duration;

use common::slow_create::{Creation, SlowCreate};
use common::{TOKEN, qdrant_url, run_the_binary, start, start_error, start_error_within, start_reading_indexes};

/// An address on this machine where nothing listens, held by a socket that is bound and does not listen: a port
/// released here could be taken by another process before the Core connects (#367). Keep the socket for the test.
fn closed_address() -> (tokio::net::TcpSocket, std::net::SocketAddr) {
    let socket = tokio::net::TcpSocket::new_v4().expect("socket");
    socket.bind("127.0.0.1:0".parse().expect("address")).expect("bind");
    let address = socket.local_addr().expect("address");
    (socket, address)
}

// fails if: without the key and without the fake chosen, the Core starts with the fake embedder, which moves every
// document written afterwards to the fake's collection (#504); or refuses only after reaching its database, where the
// migrations come before the collection
#[tokio::test]
async fn without_the_key_nor_the_fake_chosen_the_binary_exits_before_its_database() {
    // Nothing listens at Qdrant's address: a Core that went on would fail there, after its migrations, and no test
    // creates a collection under the service's fixed prefix in the shared Qdrant.
    let (_held, address) = closed_address();
    let qdrant = format!("http://{address}");
    let tokens = format!("api={TOKEN}");

    let ended = run_the_binary(&[("QDRANT_URL", &qdrant), ("CORE_CALLER_TOKENS", &tokens)]).await;

    assert_eq!(
        (ended.succeeded, ended.stderr.as_str(), ended.tables),
        (
            Some(false),
            "invalid configuration: CORE_OPENAI_API_KEY is missing; CORE_EMBEDDER=fake chooses the fake embedder, \
             never in production\n",
            0
        )
    );
}

// fails if: a start without Qdrant ends with a bare gRPC code ("Cancelled", "Internal") instead of the address
#[tokio::test]
async fn a_start_without_qdrant_fails_naming_its_address() {
    let (_held, address) = closed_address();

    let error = start_error(&format!("http://{address}")).await;

    assert_eq!(error, format!("qdrant at http://{address}/ did not answer"));
}

// fails if: the start error quotes the credentials of the Qdrant address
#[tokio::test]
async fn the_start_error_leaves_out_the_credentials_of_the_address() {
    let (_held, address) = closed_address();

    let error = start_error(&format!("http://reader:zqsecretxv@{address}/?api-key=zqsecretxv")).await;

    assert_eq!(error, format!("qdrant at http://{address}/ did not answer"));
}

// fails if: a start gives up on a collection whose creation outlived the client's deadline while Qdrant still
// creates it, ending with "did not answer" (#273)
#[tokio::test]
async fn a_start_waits_for_a_collection_whose_creation_outlived_the_client_deadline() {
    // Longer than the 5 s deadline of qdrant-client, as the creation that a loaded Qdrant finished late.
    let proxy = SlowCreate::start(&qdrant_url(), Duration::from_secs(7)).await;

    let started = start(&proxy.url).await;

    assert!(proxy.held_a_creation(), "no collection creation went through the proxy");
    assert_eq!(started.map(|_| ()), Ok(()));
}

// fails if: a start gives up on a field index whose creation outlived the client's deadline while Qdrant still creates
// it, ending with "did not answer", or starts without the index, still missing after both attempts (#367)
#[tokio::test]
async fn a_start_waits_for_a_field_index_whose_creation_outlived_the_client_deadline() {
    // Longer than both 5 s attempts of qdrant-client together: when the client gives up, the index is still missing,
    // and appears only later.
    let proxy = SlowCreate::holding(&qdrant_url(), Creation::FieldIndex, Duration::from_secs(14)).await;

    let started = start_reading_indexes(&proxy.url).await;

    assert!(
        proxy.held_a_creation(),
        "no field index creation went through the proxy"
    );
    assert_eq!(
        started.map(|(_, indexed)| indexed),
        Ok(vec![
            "data_source_id".to_string(),
            "document_key".to_string(),
            "generation".to_string(),
            "parents".to_string(),
            "revision".to_string(),
            "updated_at_ms".to_string(),
            "workspace_id".to_string(),
        ])
    );
}

// fails if: a start keeps waiting, past the deadline, for a field index that Qdrant never creates while it answers
// every other request, or ends without naming the index (#367)
#[tokio::test]
async fn a_start_fails_when_a_field_index_is_not_created_within_the_wait() {
    // Held past the end of the test: Qdrant never gets the creation.
    let proxy = SlowCreate::holding(&qdrant_url(), Creation::FieldIndex, Duration::from_secs(3600)).await;

    // Both 5 s attempts of qdrant-client and the 1 s wait end in about 11 s; a start that ignores the wait never ends.
    let error = tokio::time::timeout(
        Duration::from_secs(30),
        start_error_within(&proxy.url, Duration::from_secs(1)),
    )
    .await;

    assert_eq!(
        error,
        Ok(format!(
            "qdrant at {} did not create the index of workspace_id within 1s",
            proxy.url
        ))
    );
}
