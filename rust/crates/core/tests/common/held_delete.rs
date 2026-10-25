//! A TCP proxy in front of Qdrant's gRPC port that, once armed, holds the next deletion by filter until the test
//! releases it, or, while set to refuse, ends every connection that carries one (#324), while every other request, on the
//! same HTTP/2 connection or another, goes through (#323). It forwards
//! every HEADERS frame in order, so the HPACK state of both ends stays in step, and holds only the DATA frames of the
//! deletion's stream: Qdrant has the request open and waits for its body.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tokio::net::TcpListener;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::sync::Notify;
use tokio::task::JoinHandle;

const PREFACE_LEN: usize = 24;
const FRAME_HEADER_LEN: usize = 9;
const DATA: u8 = 0x0;

pub struct HeldDelete {
    pub url: String,
    armed: Arc<AtomicBool>,
    armed_in: Arc<Mutex<Option<String>>>,
    refusing: Arc<AtomicBool>,
    held: Arc<Notify>,
    release: Arc<Notify>,
    accept: JoinHandle<()>,
}

impl HeldDelete {
    pub async fn start(qdrant_url: &str) -> Self {
        let upstream = reqwest::Url::parse(qdrant_url).expect("Qdrant URL");
        let upstream = format!(
            "{}:{}",
            upstream.host_str().expect("Qdrant host"),
            upstream.port_or_known_default().expect("Qdrant port")
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}/", listener.local_addr().expect("address"));
        let (armed, armed_in, refusing) = (Arc::default(), Arc::default(), Arc::default());
        let (held, release) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
        let accept = tokio::spawn({
            let (armed, armed_in, refusing) = (Arc::clone(&armed), Arc::clone(&armed_in), Arc::clone(&refusing));
            let (held, release) = (Arc::clone(&held), Arc::clone(&release));
            async move {
                let mut connections = tokio::task::JoinSet::new();
                while let Ok((client, _)) = listener.accept().await {
                    let Ok(server) = tokio::net::TcpStream::connect(&upstream).await else {
                        continue;
                    };
                    let (client_read, client_write) = client.into_split();
                    let (server_read, server_write) = server.into_split();
                    connections.spawn(copy(server_read, client_write));
                    let gate = Gate {
                        armed: Arc::clone(&armed),
                        armed_in: Arc::clone(&armed_in),
                        refusing: Arc::clone(&refusing),
                        held: Arc::clone(&held),
                        release: Arc::clone(&release),
                    };
                    connections.spawn(forward_client(client_read, server_write, gate));
                }
            }
        });
        Self {
            url,
            armed,
            armed_in,
            refusing,
            held,
            release,
            accept,
        }
    }

    /// The next deletion by filter is held.
    pub fn arm(&self) {
        self.armed.store(true, Ordering::SeqCst);
    }

    /// The next deletion by filter in `collection` is held; those in other collections go through (#372).
    pub fn arm_in(&self, collection: &str) {
        *self.armed_in.lock().expect("the armed collection") = Some(collection.to_string());
    }

    /// Every deletion by filter fails until `accept`: the proxy ends the connection that carries it before Qdrant
    /// reads it. Not only the next one: the Qdrant client sends a request again once on a new connection.
    pub fn refuse(&self) {
        self.refusing.store(true, Ordering::SeqCst);
    }

    pub fn accept(&self) {
        self.refusing.store(false, Ordering::SeqCst);
    }

    /// Returns once a deletion is held.
    pub async fn wait_held(&self) {
        self.held.notified().await;
    }

    /// Sends the held deletion on to Qdrant.
    pub fn release(&self) {
        self.release.notify_one();
    }
}

impl Drop for HeldDelete {
    fn drop(&mut self) {
        // Aborting the accept loop drops its JoinSet, which aborts every connection.
        self.accept.abort();
    }
}

struct Gate {
    armed: Arc<AtomicBool>,
    armed_in: Arc<Mutex<Option<String>>>,
    refusing: Arc<AtomicBool>,
    held: Arc<Notify>,
    release: Arc<Notify>,
}

impl Gate {
    /// Whether the deletion is in the collection the proxy was armed for, disarming it if so.
    fn takes(&self, payload: &[u8]) -> bool {
        let mut armed_in = self.armed_in.lock().expect("the armed collection");
        let named = collection_of(payload).map(|(name, _)| name);
        if armed_in
            .as_deref()
            .map(str::as_bytes)
            .is_some_and(|armed| named == Some(armed))
        {
            *armed_in = None;
            return true;
        }
        false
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

/// A protobuf varint at the start of `bytes`, and the bytes after it.
fn varint(bytes: &[u8]) -> Option<(usize, &[u8])> {
    let mut value = 0usize;
    for (i, byte) in bytes.iter().enumerate().take(4) {
        value |= usize::from(byte & 0x7f) << (7 * i);
        if byte & 0x80 == 0 {
            return Some((value, &bytes[i + 1..]));
        }
    }
    None
}

/// The collection a gRPC message names in its field 1, as `DeletePoints` and `UpsertPoints` do.
fn collection_of(payload: &[u8]) -> Option<(&[u8], &[u8])> {
    let Some([0x0a, rest @ ..]) = payload.get(5..) else {
        return None;
    };
    let (name_len, rest) = varint(rest)?;
    Some((rest.get(..name_len)?, rest.get(name_len..)?))
}

/// Whether the payload of a DATA frame is a gRPC `DeletePoints` message by filter: field 1, the collection name, then
/// field 2, `wait`, then field 3, the points selector, whose field is 2, the filter. An upsert has the same first
/// fields, and its first point starts with field 1, the id.
fn is_delete_by_filter(payload: &[u8]) -> bool {
    let Some((_, rest)) = collection_of(payload) else {
        return false;
    };
    let rest = rest.strip_prefix(&[0x10, 0x01]).unwrap_or(rest);
    let Some(rest) = rest.strip_prefix(&[0x1a]) else {
        return false;
    };
    matches!(varint(rest), Some((_, [0x12, ..])))
}

async fn forward_client(from: OwnedReadHalf, to: OwnedWriteHalf, gate: Gate) {
    let mut inbox = Vec::new();
    let mut preface_seen = false;
    let mut holding: Option<u32> = None;
    let mut held = Vec::new();
    loop {
        let read = if held.is_empty() {
            read_some(&from, &mut inbox).await
        } else {
            tokio::select! {
                read = read_some(&from, &mut inbox) => read,
                () = gate.release.notified() => {
                    if !write_all(&to, &held).await {
                        return;
                    }
                    held.clear();
                    continue;
                }
            }
        };
        if read == 0 {
            return;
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
            let kind = frame[3];
            let stream = u32::from_be_bytes([frame[5], frame[6], frame[7], frame[8]]) & 0x7fff_ffff;
            if kind == DATA && holding == Some(stream) {
                held.extend_from_slice(&frame);
                continue;
            }
            if kind == DATA && is_delete_by_filter(&frame[FRAME_HEADER_LEN..]) && gate.refusing.load(Ordering::SeqCst) {
                // Dropping both halves toward Qdrant ends the connection; the client sees its stream fail.
                return;
            }
            if kind == DATA
                && is_delete_by_filter(&frame[FRAME_HEADER_LEN..])
                && (gate.armed.swap(false, Ordering::SeqCst) || gate.takes(&frame[FRAME_HEADER_LEN..]))
            {
                holding = Some(stream);
                held.extend_from_slice(&frame);
                gate.held.notify_one();
                continue;
            }
            ready.extend_from_slice(&frame);
        }
        if !write_all(&to, &ready).await {
            return;
        }
    }
}
