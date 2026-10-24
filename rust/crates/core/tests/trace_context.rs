//! #332: a call to the Core goes on in its caller's trace. Alone in its test binary: it installs the process's
//! subscriber, which can only happen once per process, and each test reads only the spans of its own trace.
#![cfg(test)]

mod common;

use std::io::Write;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use agora_core::telemetry::{Export, Telemetry, subscriber};
use common::{TestCore, document, workspace};
use opentelemetry::Value;
use opentelemetry_sdk::logs::InMemoryLogExporter;
use opentelemetry_sdk::trace::{InMemorySpanExporter, SpanData};
use serde_json::json;
use uuid::Uuid;

const CANARY: &str = "zqcanaryxv";

#[derive(Clone, Default)]
struct Buffer(Arc<Mutex<Vec<u8>>>);

impl Write for Buffer {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut buffer) = self.0.lock() {
            buffer.extend_from_slice(bytes);
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// What leaves the process: the exported spans and log records, and the lines on stdout.
struct Exported {
    spans: InMemorySpanExporter,
    logs: InMemoryLogExporter,
    stdout: Buffer,
    _telemetry: Telemetry,
}

static EXPORTED: OnceLock<Exported> = OnceLock::new();

fn exported() -> &'static Exported {
    EXPORTED.get_or_init(|| {
        let spans = InMemorySpanExporter::default();
        let logs = InMemoryLogExporter::default();
        let stdout = Buffer::default();
        let writer = stdout.clone();
        let export = Export::Immediate(spans.clone(), logs.clone());
        let (installed, telemetry) = subscriber(export, move || writer.clone());
        tracing::subscriber::set_global_default(installed).unwrap();
        Exported {
            spans,
            logs,
            stdout,
            _telemetry: telemetry,
        }
    })
}

fn exporter() -> &'static InMemorySpanExporter {
    &exported().spans
}

/// A trace and a span of the caller, as W3C `traceparent` writes them, sampled.
fn caller_span() -> (String, String, String) {
    let trace = Uuid::new_v4().simple().to_string();
    let span = Uuid::new_v4().simple().to_string()[..16].to_string();
    let traceparent = format!("00-{trace}-{span}-01");
    (trace, span, traceparent)
}

/// The spans of `trace` once the one named `last` has ended: the request's span ends after its answer is sent.
async fn spans_of(trace: &str, last: &str) -> Vec<SpanData> {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let spans: Vec<SpanData> = exporter()
            .get_finished_spans()
            .unwrap()
            .into_iter()
            .filter(|span| span.span_context.trace_id().to_string() == trace)
            .collect();
        if spans.iter().any(|span| span.name == last) || Instant::now() > deadline {
            return spans;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn named<'a>(spans: &'a [SpanData], name: &str) -> &'a SpanData {
    let names: Vec<&str> = spans.iter().map(|span| span.name.as_ref()).collect();
    spans
        .iter()
        .find(|span| span.name == name)
        .unwrap_or_else(|| panic!("no span {name} in {names:?}"))
}

fn run_id_of(span: &SpanData) -> Option<String> {
    span.attributes
        .iter()
        .find(|kv| kv.key.as_str() == "agora.run.id")
        .map(|kv| match &kv.value {
            Value::String(value) => value.to_string(),
            other => format!("{other:?}"),
        })
}

// fails if: the Core opens the span of a search outside its caller's trace, not under the caller's span, without the
// run's id the caller sent, or with the query in it (ADR-0014, ADR-0038)
#[tokio::test]
async fn a_search_goes_on_in_the_callers_trace_under_its_span_with_the_run_id_and_without_the_query() {
    exporter();
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    core.upsert(&ws, &ds, "page", &["page"], "the launch plan").await;
    let (trace, caller, traceparent) = caller_span();
    let run = format!("run_{}", Uuid::now_v7());

    let (status, body) = core
        .post_with(
            "/v1/search",
            &json!({
                "query": format!("{CANARY} query"),
                "top_k": 5,
                "filter": { "workspace_id": ws, "slices": [{ "data_source_id": ds }] },
            }),
            &[
                ("traceparent", &traceparent),
                ("baggage", &format!("agora.run.id={run}")),
            ],
        )
        .await;

    assert_eq!(status, 200, "{body}");
    let spans = spans_of(&trace, "POST /v1/search").await;
    let request = named(&spans, "POST /v1/search");
    let search = named(&spans, "core.search");
    assert_eq!(request.parent_span_id.to_string(), caller);
    assert_eq!(search.parent_span_id, request.span_context.span_id());
    assert_eq!(run_id_of(request), Some(run.clone()));
    assert_eq!(run_id_of(search), Some(run));
    assert!(!format!("{spans:?}").contains(CANARY), "a span carries the query");
}

// fails if: the indexing or the removal of a document opens its spans outside the trace of the Connectors' call
#[tokio::test]
async fn an_indexing_and_a_removal_go_on_in_the_callers_trace() {
    exporter();
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let (upsert_trace, upsert_caller, upsert_parent) = caller_span();
    let (remove_trace, remove_caller, remove_parent) = caller_span();

    let page = document(
        &ws,
        &ds,
        "page",
        &["page"],
        &[json!({ "level": 0, "content": "a page" })],
    );
    let (upserted, _) = core
        .post_with("/v1/documents", &page, &[("traceparent", &upsert_parent)])
        .await;
    let removal = json!({ "workspace_id": ws, "data_source_id": ds, "document_id": "page" });
    let (removed, body) = core
        .post_with("/v1/documents/remove", &removal, &[("traceparent", &remove_parent)])
        .await;

    assert_eq!((upserted, removed), (200, 200), "{body}");
    let upsert_spans = spans_of(&upsert_trace, "POST /v1/documents").await;
    let request = named(&upsert_spans, "POST /v1/documents");
    assert_eq!(request.parent_span_id.to_string(), upsert_caller);
    assert_eq!(
        named(&upsert_spans, "core.upsert").parent_span_id,
        request.span_context.span_id()
    );
    assert_eq!(run_id_of(request), None);
    let remove_spans = spans_of(&remove_trace, "POST /v1/documents/remove").await;
    let request = named(&remove_spans, "POST /v1/documents/remove");
    assert_eq!(request.parent_span_id.to_string(), remove_caller);
}

// fails if: the Core copies to its spans another entry of the caller's baggage, or a value that is not a run's id
// under the run's key: baggage is free text, and only a run's id may leave in a span (ADR-0014)
#[tokio::test]
async fn only_a_run_id_leaves_the_baggage_and_nothing_else_does() {
    exporter();
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let (trace, _, traceparent) = caller_span();

    let (status, body) = core
        .post_with(
            "/v1/search",
            &json!({
                "query": "plan",
                "top_k": 5,
                "filter": { "workspace_id": ws, "slices": [{ "data_source_id": ds }] },
            }),
            &[
                ("traceparent", &traceparent),
                (
                    "baggage",
                    &format!("agora.run.id=run_{CANARY},user.email={CANARY}%40example.com"),
                ),
            ],
        )
        .await;

    assert_eq!(status, 200, "{body}");
    let spans = spans_of(&trace, "POST /v1/search").await;
    let request = named(&spans, "POST /v1/search");
    assert_eq!(run_id_of(request), None);
    assert_eq!(run_id_of(named(&spans, "core.search")), None);
    assert!(!format!("{spans:?}").contains(CANARY), "a span carries the baggage");
}

// fails if: the Core keeps the caller's `tracestate` in the span context of its spans, which the OTLP export sends as
// it came, or in a log line, or drops the caller's trace with it: a `tracestate` is the caller's free text (ADR-0014)
#[tokio::test]
async fn a_callers_tracestate_leaves_no_trace_and_the_call_stays_in_the_callers_trace() {
    const LEAK: &str = "zqstatecanaryxv";
    exported();
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let search = json!({
        "query": "plan",
        "top_k": 5,
        "filter": { "workspace_id": ws, "slices": [{ "data_source_id": ds }] },
    });
    let tracestates = [format!("broken={LEAK},="), format!("vendor={LEAK}")];

    let mut calls = Vec::new();
    for tracestate in &tracestates {
        let (trace, caller, traceparent) = caller_span();
        let headers = [
            ("traceparent", traceparent.as_str()),
            ("tracestate", tracestate.as_str()),
        ];
        let (status, body) = core.post_with("/v1/search", &search, &headers).await;
        assert_eq!(status, 200, "{body}");
        calls.push((trace, caller));
    }

    let out = exported();
    for (trace, caller) in &calls {
        let spans = spans_of(trace, "POST /v1/search").await;
        let request = named(&spans, "POST /v1/search");
        assert_eq!(request.parent_span_id.to_string(), *caller);
        for span in &spans {
            assert_eq!(span.span_context.trace_state().header(), "", "{}", span.name);
        }
    }
    let spans = format!("{:?}", out.spans.get_finished_spans().unwrap());
    assert!(!spans.contains(LEAK), "a span carries the caller's tracestate");
    let lines = String::from_utf8(out.stdout.0.lock().unwrap().clone()).unwrap();
    assert!(!lines.contains(LEAK), "a log line carries the caller's tracestate");
    let records = format!("{:?}", out.logs.get_emitted_logs().unwrap());
    assert!(
        !records.contains(LEAK),
        "an exported log record carries the caller's tracestate"
    );
}

// fails if: a baggage or a traceparent that does not parse reaches a log line, an exported log record or a span, as
// the propagator's warning about a malformed baggage does, even for a request refused for want of a token (ADR-0014)
#[tokio::test]
async fn a_malformed_baggage_or_traceparent_leaves_no_trace_of_its_value() {
    const LEAK: &str = "zqleakcanaryxv";
    exported();
    let core = TestCore::start().await;
    let ws = workspace();
    let ds = core.data_source(&ws, "notion").await;
    let search = json!({
        "query": "plan",
        "top_k": 5,
        "filter": { "workspace_id": ws, "slices": [{ "data_source_id": ds }] },
    });
    let (_, _, traceparent) = caller_span();
    let baggages = [
        format!("user.email={LEAK}@example.com,broken"),
        format!("user.name=%FF{LEAK}"),
        LEAK.to_string(),
        format!("agora.run.id=run_{LEAK};{LEAK}=%FF,=,;;"),
    ];
    let traceparents = [
        format!("00-{LEAK}-{LEAK}-01"),
        format!("zz-{LEAK}"),
        format!("{traceparent}-{LEAK}"),
    ];

    let mut statuses = Vec::new();
    for baggage in &baggages {
        let headers = [("traceparent", traceparent.as_str()), ("baggage", baggage.as_str())];
        statuses.push(core.post_with("/v1/search", &search, &headers).await.0);
        statuses.push(core.post_unauthenticated_with("/v1/search", &search, &headers).await);
    }
    for malformed in &traceparents {
        let headers = [
            ("traceparent", malformed.as_str()),
            ("tracestate", LEAK),
            ("baggage", LEAK),
        ];
        statuses.push(core.post_with("/v1/search", &search, &headers).await.0);
        statuses.push(core.post_unauthenticated_with("/v1/search", &search, &headers).await);
    }

    assert_eq!(statuses, [200, 401].repeat(baggages.len() + traceparents.len()));
    let out = exported();
    let lines = String::from_utf8(out.stdout.0.lock().unwrap().clone()).unwrap();
    assert!(lines.contains("request completed"), "{lines}");
    assert!(
        !lines.contains(LEAK),
        "a log line carries the caller's headers: {lines}"
    );
    let records = format!("{:?}", out.logs.get_emitted_logs().unwrap());
    assert!(
        !records.contains(LEAK),
        "an exported log record carries the caller's headers"
    );
    let spans = format!("{:?}", out.spans.get_finished_spans().unwrap());
    assert!(!spans.contains(LEAK), "a span carries the caller's headers");
}
