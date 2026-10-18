#![cfg(test)]
mod common;

use std::time::Duration;

use common::slow_create::SlowCreate;
use common::{qdrant_url, start, start_error};

/// An address on this machine where nothing listens.
fn closed_address() -> std::net::SocketAddr {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    listener.local_addr().expect("address")
}

// fails if: a start without Qdrant ends with a bare gRPC code ("Cancelled", "Internal") instead of the address
#[tokio::test]
async fn a_start_without_qdrant_fails_naming_its_address() {
    let address = closed_address();

    let error = start_error(&format!("http://{address}")).await;

    assert_eq!(error, format!("qdrant at http://{address}/ did not answer"));
}

// fails if: the start error quotes the credentials of the Qdrant address
#[tokio::test]
async fn the_start_error_leaves_out_the_credentials_of_the_address() {
    let address = closed_address();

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
