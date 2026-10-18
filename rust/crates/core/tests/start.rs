#![cfg(test)]
mod common;

use common::start_error;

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
