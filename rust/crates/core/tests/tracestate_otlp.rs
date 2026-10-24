//! #360: what the Core sends over OTLP/HTTP, byte for byte, to a collector that keeps the requests' bodies. Alone in
//! its test binary: it installs the process's subscriber, which can only happen once per process.
#![cfg(test)]

mod common;

use std::future::Future;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::pin::pin;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::task::{Poll, Waker};
use std::time::{Duration, Instant};

use agora_core::telemetry::{Export, subscriber};
use common::{TestCore, workspace};
use opentelemetry_otlp::WithExportConfig;
use opentelemetry_sdk::error::OTelSdkResult;
use opentelemetry_sdk::logs::InMemoryLogExporter;
use opentelemetry_sdk::trace::{SpanData, SpanExporter};
use serde_json::json;
use uuid::Uuid;

/// The bodies of the OTLP requests a collector on a local port received, as they came.
#[derive(Clone, Default)]
struct Collector(Arc<Mutex<Vec<Vec<u8>>>>);

impl Collector {
    /// Listens on a free port, answers every request with an empty `200`, and returns the traces' endpoint.
    fn start(&self) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let bodies = self.0.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let bodies = bodies.clone();
                std::thread::spawn(move || serve(stream, &bodies));
            }
        });
        format!("http://{address}/v1/traces")
    }

    fn bodies(&self) -> Vec<Vec<u8>> {
        self.0.lock().unwrap().clone()
    }
}

/// HTTP/1.1 with `content-length`, as the OTLP exporter sends, for as long as the connection stays open.
fn serve(stream: TcpStream, bodies: &Mutex<Vec<Vec<u8>>>) {
    let mut writer = stream.try_clone().unwrap();
    let mut reader = BufReader::new(stream);
    loop {
        let mut length = 0;
        let mut line = String::new();
        loop {
            line.clear();
            if reader.read_line(&mut line).unwrap_or(0) == 0 {
                return;
            }
            if line == "\r\n" {
                break;
            }
            if let Some((name, value)) = line.split_once(':')
                && name.eq_ignore_ascii_case("content-length")
            {
                length = value.trim().parse().unwrap();
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        bodies.lock().unwrap().push(body);
        let answer = "HTTP/1.1 200 OK\r\ncontent-type: application/x-protobuf\r\ncontent-length: 0\r\n\r\n";
        writer.write_all(answer.as_bytes()).unwrap();
    }
}

/// Hands each finished span to a thread of its own that exports it over OTLP/HTTP right away: the exporter's blocking
/// client cannot run on a thread of the server's runtime, and the test waits for what reached the collector.
#[derive(Debug)]
struct Relay(Mutex<mpsc::Sender<Vec<SpanData>>>);

impl Relay {
    fn to(endpoint: String) -> Self {
        let (sender, receiver) = mpsc::channel::<Vec<SpanData>>();
        std::thread::spawn(move || {
            let otlp = opentelemetry_otlp::SpanExporter::builder()
                .with_http()
                .with_endpoint(endpoint)
                .build()
                .unwrap();
            for batch in receiver {
                block_on(otlp.export(batch)).unwrap();
            }
        });
        Self(Mutex::new(sender))
    }
}

impl SpanExporter for Relay {
    async fn export(&self, batch: Vec<SpanData>) -> OTelSdkResult {
        self.0.lock().unwrap().send(batch).unwrap();
        Ok(())
    }
}

/// The exporter's future does its blocking work when polled, so polling it until it is ready is enough.
fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = pin!(future);
    let mut cx = std::task::Context::from_waker(Waker::noop());
    loop {
        if let Poll::Ready(output) = future.as_mut().poll(&mut cx) {
            return output;
        }
        std::thread::yield_now();
    }
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|window| window == needle)
}

fn trace_id_bytes(trace: &str) -> Vec<u8> {
    (0..trace.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&trace[at..at + 2], 16).unwrap())
        .collect()
}

// fails if: the OTLP export of the Core carries the caller's `tracestate` or an entry of its `baggage` other than the
// run's id, in a span, as the trace state of its parent or in a link, or the call leaves its caller's trace or loses
// the run's id (ADR-0014, ADR-0038)
#[tokio::test]
async fn the_raw_otlp_export_carries_neither_the_callers_tracestate_nor_its_baggage() {
    const LEAK: &str = "zqotlpcanaryxv";
    let collector = Collector::default();
    let endpoint = collector.start();
    let export = Export::Immediate(Relay::to(endpoint), InMemoryLogExporter::default());
    let (installed, _telemetry) = subscriber(export, std::io::sink);
    tracing::subscriber::set_global_default(installed).unwrap();

    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let search = json!({
        "query": "plan",
        "top_k": 5,
        "filter": { "workspace_id": ws, "slices": [{ "data_source_id": ds }] },
    });
    let run = format!("run_{}", Uuid::now_v7());
    let baggage = format!("agora.run.id={run},user.email={LEAK}%40example.com");
    let tracestates = [format!("vendor={LEAK}"), format!("broken={LEAK},=")];

    let mut traces = Vec::new();
    for tracestate in &tracestates {
        let trace = Uuid::new_v4().simple().to_string();
        let caller = &Uuid::new_v4().simple().to_string()[..16];
        let traceparent = format!("00-{trace}-{caller}-01");
        let headers = [
            ("traceparent", traceparent.as_str()),
            ("tracestate", tracestate.as_str()),
            ("baggage", baggage.as_str()),
        ];
        let (status, body) = core.post_with("/v1/search", &search, &headers).await;
        assert_eq!(status, 200, "{body}");
        traces.push(trace_id_bytes(&trace));
    }

    // The request's span ends after its answer is sent: wait until each trace's has reached the collector.
    let deadline = Instant::now() + Duration::from_secs(10);
    let exported = |trace: &[u8], bodies: &[Vec<u8>]| {
        bodies
            .iter()
            .any(|body| contains(body, trace) && contains(body, b"POST /v1/search"))
    };
    while !traces.iter().all(|trace| exported(trace, &collector.bodies())) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let bodies = collector.bodies();
    for trace in &traces {
        assert!(exported(trace, &bodies), "the call left its caller's trace");
        assert!(
            bodies
                .iter()
                .any(|body| contains(body, trace) && contains(body, run.as_bytes())),
            "the call lost the run's id"
        );
    }
    for body in &bodies {
        assert!(
            !contains(body, LEAK.as_bytes()),
            "the OTLP export carries the caller's tracestate or baggage"
        );
    }
}
