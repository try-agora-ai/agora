//! A TCP proxy in front of Qdrant's gRPC port that holds the first collection creation for longer than the client's
//! deadline, as a loaded Qdrant did (#273). It reads the HTTP/2 frames the client sends and, from the HEADERS of the
//! request whose message is a `CreateCollection`, holds everything that client sends, in order, so the HPACK state of
//! both ends stays in step. The client's reset of that request is dropped, and so is its closing of the connection:
//! Qdrant still gets the whole creation, late, and finishes it after the client stopped waiting.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tokio::net::TcpListener;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::task::JoinHandle;
use tokio::time::Instant;

const PREFACE_LEN: usize = 24;
const FRAME_HEADER_LEN: usize = 9;
const DATA: u8 = 0x0;
const HEADERS: u8 = 0x1;
const RST_STREAM: u8 = 0x3;
const END_STREAM: u8 = 0x1;

pub struct SlowCreate {
    pub url: String,
    held: Arc<AtomicBool>,
    accept: JoinHandle<()>,
}

impl SlowCreate {
    pub async fn start(qdrant_url: &str, delay: Duration) -> Self {
        let upstream = reqwest::Url::parse(qdrant_url).expect("Qdrant URL");
        let upstream = format!(
            "{}:{}",
            upstream.host_str().expect("Qdrant host"),
            upstream.port_or_known_default().expect("Qdrant port")
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}/", listener.local_addr().expect("address"));
        let held = Arc::new(AtomicBool::new(false));
        let accept = tokio::spawn({
            let held = held.clone();
            async move {
                let mut connections = tokio::task::JoinSet::new();
                while let Ok((client, _)) = listener.accept().await {
                    let Ok(server) = tokio::net::TcpStream::connect(&upstream).await else {
                        continue;
                    };
                    let (client_read, client_write) = client.into_split();
                    let (server_read, server_write) = server.into_split();
                    connections.spawn(copy(server_read, client_write));
                    connections.spawn(forward_client(client_read, server_write, held.clone(), delay));
                }
            }
        });
        Self { url, held, accept }
    }

    /// Whether a collection creation went through the proxy and was held.
    pub fn held_a_creation(&self) -> bool {
        self.held.load(Ordering::SeqCst)
    }
}

impl Drop for SlowCreate {
    fn drop(&mut self) {
        // Aborting the accept loop drops its JoinSet, which aborts every connection.
        self.accept.abort();
    }
}

async fn read_some(from: &OwnedReadHalf, into: &mut Vec<u8>) -> usize {
    let mut buffer = [0u8; 16 * 1024];
    loop {
        if from.readable().await.is_err() {
            return 0;
        }
        match from.try_read(&mut buffer) {
            Ok(read) => {
                into.extend_from_slice(&buffer[..read]);
                return read;
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
            Err(_) => return 0,
        }
    }
}

async fn write_all(to: &OwnedWriteHalf, mut bytes: &[u8]) -> bool {
    while !bytes.is_empty() {
        if to.writable().await.is_err() {
            return false;
        }
        match to.try_write(bytes) {
            Ok(written) => bytes = &bytes[written..],
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
            Err(_) => return false,
        }
    }
    true
}

async fn copy(from: OwnedReadHalf, to: OwnedWriteHalf) {
    let mut bytes = Vec::new();
    while read_some(&from, &mut bytes).await > 0 {
        if !write_all(&to, &bytes).await {
            return;
        }
        bytes.clear();
    }
}

/// Whether the payload of a DATA frame is a gRPC `CreateCollection` message: field 1, the collection name, followed
/// by field 10, the vectors config. Checking the existence of a collection sends the name alone, and creating a field
/// index sends field 2 after it.
fn is_create_collection(payload: &[u8]) -> bool {
    let Some(message) = payload.get(5..) else {
        return false;
    };
    match message {
        [0x0a, name_len, rest @ ..] => rest.get(usize::from(*name_len)) == Some(&0x52),
        _ => false,
    }
}

async fn forward_client(from: OwnedReadHalf, to: OwnedWriteHalf, held: Arc<AtomicBool>, delay: Duration) {
    let mut inbox = Vec::new();
    let mut preface_seen = false;
    // A request whose HEADERS wait here until its first DATA frame says what it is.
    let mut deciding: Option<u32> = None;
    let mut creation: Option<(u32, Instant)> = None;
    let mut waiting = Vec::new();
    loop {
        let read = match creation {
            Some((_, until)) => tokio::time::timeout_at(until, read_some(&from, &mut inbox)).await.ok(),
            None => Some(read_some(&from, &mut inbox).await),
        };
        match read {
            Some(0) => {
                // At the deadline the client resets the request and closes its connection. Qdrant still gets the
                // creation on time, on a connection that stays open until the proxy is dropped.
                if let Some((_, until)) = creation {
                    tokio::time::sleep_until(until).await;
                    if write_all(&to, &waiting).await {
                        std::future::pending::<()>().await;
                    }
                }
                return;
            }
            Some(_) => {}
            None => {
                creation = None;
                if !write_all(&to, &waiting).await {
                    return;
                }
                waiting.clear();
            }
        }
        let mut ready = Vec::new();
        if !preface_seen {
            if inbox.len() < PREFACE_LEN {
                continue;
            }
            ready.extend(inbox.drain(..PREFACE_LEN));
            preface_seen = true;
        }
        while inbox.len() >= FRAME_HEADER_LEN {
            let length = usize::from(inbox[0]) << 16 | usize::from(inbox[1]) << 8 | usize::from(inbox[2]);
            if inbox.len() < FRAME_HEADER_LEN + length {
                break;
            }
            let frame: Vec<u8> = inbox.drain(..FRAME_HEADER_LEN + length).collect();
            let (kind, flags) = (frame[3], frame[4]);
            let stream = u32::from_be_bytes([frame[5], frame[6], frame[7], frame[8]]) & 0x7fff_ffff;
            if let Some((creating, _)) = creation {
                if !(kind == RST_STREAM && stream == creating) {
                    waiting.extend_from_slice(&frame);
                }
                continue;
            }
            if let Some(request) = deciding {
                waiting.extend_from_slice(&frame);
                if kind == DATA && stream == request {
                    deciding = None;
                    if is_create_collection(&frame[FRAME_HEADER_LEN..]) && !held.swap(true, Ordering::SeqCst) {
                        creation = Some((request, Instant::now() + delay));
                    } else {
                        ready.append(&mut waiting);
                    }
                }
                continue;
            }
            if kind == HEADERS && flags & END_STREAM == 0 && !held.load(Ordering::SeqCst) {
                deciding = Some(stream);
                waiting.extend_from_slice(&frame);
                continue;
            }
            ready.extend_from_slice(&frame);
        }
        if !write_all(&to, &ready).await {
            return;
        }
    }
}
