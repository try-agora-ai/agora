//! Traces, logs and metrics over OTLP/HTTP (ADR-0033), as the service `agora-core`, and JSON logs on stdout. Spans
//! and log lines carry counts, durations and ids, never the text of a document, a title or a query (ADR-0014): no
//! span or event of ours records them, and the libraries that could (sqlx, hyper, tonic) only log warnings. The PDF
//! readers (pdf-extract, lopdf) write through the `log` crate, the glyphs they read included; the process installs no
//! `log` bridge (`tracing-log`, `SubscriberInitExt::init`), so those records go nowhere, and must keep going nowhere.

use std::time::Duration;

use axum::http::HeaderMap;
use opentelemetry::baggage::BaggageExt;
use opentelemetry::propagation::{Extractor, TextMapPropagator};
use opentelemetry::trace::{Span as _, TracerProvider as _};
use opentelemetry::{Context, KeyValue};
use opentelemetry_appender_tracing::layer::OpenTelemetryTracingBridge;
use opentelemetry_sdk::Resource;
use opentelemetry_sdk::error::OTelSdkResult;
use opentelemetry_sdk::logs::{LogExporter, SdkLoggerProvider};
use opentelemetry_sdk::metrics::SdkMeterProvider;
use opentelemetry_sdk::propagation::TraceContextPropagator;
use opentelemetry_sdk::trace::{SdkTracerProvider, Span, SpanData, SpanExporter, SpanProcessor};
use tracing::Subscriber;
use tracing_subscriber::EnvFilter;
use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::layer::SubscriberExt;

const SERVICE_NAME: &str = "agora-core";
/// Libraries whose debug output can carry statements, headers or payloads stay at warnings.
const DEFAULT_FILTER: &str = "info,sqlx=warn,hyper=warn,h2=warn,tonic=warn,reqwest=warn,tower=warn,opentelemetry=warn";
/// The run's id, under the same name in the caller's baggage and in our spans (ADR-0038).
const RUN_ID: &str = "agora.run.id";

/// The providers to flush at shutdown.
pub struct Telemetry {
    tracer: Option<SdkTracerProvider>,
    logger: Option<SdkLoggerProvider>,
    meter: Option<SdkMeterProvider>,
}

/// Where spans and logs go besides stdout.
pub enum Export<S, L> {
    None,
    /// Each span and log record leaves as soon as it ends: for tests.
    Immediate(S, L),
    /// In batches, from a thread of the SDK: for the service.
    Batched(S, L),
}

fn resource() -> Resource {
    let name = std::env::var("OTEL_SERVICE_NAME").ok().filter(|name| !name.is_empty());
    Resource::builder()
        .with_service_name(name.unwrap_or_else(|| SERVICE_NAME.to_string()))
        .build()
}

fn filter() -> EnvFilter {
    EnvFilter::try_from_env("RUST_LOG").unwrap_or_else(|_| EnvFilter::new(DEFAULT_FILTER))
}

/// The subscriber of the whole process: JSON lines on `stdout`, and spans and logs to `export`.
pub fn subscriber<S, L, W>(export: Export<S, L>, stdout: W) -> (Box<dyn Subscriber + Send + Sync>, Telemetry)
where
    S: SpanExporter + 'static,
    L: LogExporter + 'static,
    W: for<'w> MakeWriter<'w> + Send + Sync + 'static,
{
    let json = tracing_subscriber::fmt::layer()
        .json()
        .with_current_span(true)
        .with_span_list(false)
        .with_writer(stdout);
    let base = tracing_subscriber::registry().with(filter()).with(json);
    let (tracer, logger) = match export {
        Export::None => {
            return (
                Box::new(base),
                Telemetry {
                    tracer: None,
                    logger: None,
                    meter: None,
                },
            );
        }
        Export::Immediate(spans, logs) => (
            SdkTracerProvider::builder()
                .with_resource(resource())
                .with_span_processor(RunIdSpanProcessor)
                .with_simple_exporter(spans)
                .build(),
            SdkLoggerProvider::builder()
                .with_resource(resource())
                .with_simple_exporter(logs)
                .build(),
        ),
        Export::Batched(spans, logs) => (
            SdkTracerProvider::builder()
                .with_resource(resource())
                .with_span_processor(RunIdSpanProcessor)
                .with_batch_exporter(spans)
                .build(),
            SdkLoggerProvider::builder()
                .with_resource(resource())
                .with_batch_exporter(logs)
                .build(),
        ),
    };
    let traces = tracing_opentelemetry::layer().with_tracer(tracer.tracer(SERVICE_NAME));
    let logs = OpenTelemetryTracingBridge::new(&logger);
    let subscriber = base.with(traces).with(logs);
    (
        Box::new(subscriber),
        Telemetry {
            tracer: Some(tracer),
            logger: Some(logger),
            meter: None,
        },
    )
}

impl Telemetry {
    /// Installs the process's subscriber: OTLP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set (and `OTEL_SDK_DISABLED`
    /// is not `true`), stdout only otherwise, as in development and the tests.
    pub fn init() -> Result<Self, Box<dyn std::error::Error>> {
        let endpoint = std::env::var("OTEL_EXPORTER_OTLP_ENDPOINT").is_ok_and(|value| !value.is_empty());
        let disabled = std::env::var("OTEL_SDK_DISABLED").is_ok_and(|value| value == "true");
        if !endpoint || disabled {
            let (subscriber, telemetry) = subscriber::<NoSpans, NoLogs, _>(Export::None, std::io::stdout);
            tracing::subscriber::set_global_default(subscriber)?;
            return Ok(telemetry);
        }
        let spans = opentelemetry_otlp::SpanExporter::builder().with_http().build()?;
        let logs = opentelemetry_otlp::LogExporter::builder().with_http().build()?;
        let metrics = opentelemetry_otlp::MetricExporter::builder().with_http().build()?;
        let meter = SdkMeterProvider::builder()
            .with_resource(resource())
            .with_periodic_exporter(metrics)
            .build();
        opentelemetry::global::set_meter_provider(meter.clone());
        let (subscriber, mut telemetry) = subscriber(Export::Batched(spans, logs), std::io::stdout);
        tracing::subscriber::set_global_default(subscriber)?;
        telemetry.meter = Some(meter);
        Ok(telemetry)
    }

    /// Sends what is queued, for at most a few seconds; a failure of the exporter does not fail the shutdown.
    pub fn shutdown(self) {
        let deadline = Duration::from_secs(3);
        if let Some(tracer) = self.tracer {
            let _ = tracer.shutdown_with_timeout(deadline);
        }
        if let Some(logger) = self.logger {
            let _ = logger.shutdown_with_timeout(deadline);
        }
        if let Some(meter) = self.meter {
            let _ = meter.shutdown_with_timeout(deadline);
        }
    }
}

/// #332: the trace the caller sent, from its W3C `traceparent`, and the run's id from its `baggage`, to open the span
/// of a request as a child of the caller's span. Without them, or with one that does not parse, the request opens a
/// trace of its own. #360: the caller's `tracestate` is never read: it is free text, and the span context keeps it in
/// every span of the trace, which the OTLP export sends as it came (ADR-0014). No service of ours writes one.
pub fn caller_context(headers: &HeaderMap) -> Context {
    let carrier = Headers(headers);
    let trace = TraceContextPropagator::new().extract(&carrier);
    match run_id_in(headers) {
        Some(run) => trace.with_baggage([KeyValue::new(RUN_ID, run.to_string())]),
        None => trace,
    }
}

/// The run's id in the caller's `baggage`, when the entry under `agora.run.id` is one. Read here instead of by the
/// SDK's `BaggagePropagator`, which logs a header it cannot parse whole, and the baggage is the caller's free text
/// (ADR-0014): nothing of the header but a run's id is kept, and nothing of it is logged.
fn run_id_in(headers: &HeaderMap) -> Option<&str> {
    headers
        .get_all("baggage")
        .iter()
        .filter_map(|header| header.to_str().ok())
        .flat_map(|header| header.split(','))
        .filter_map(|member| member.split(';').next()?.split_once('='))
        .find(|(key, _)| key.trim() == RUN_ID)
        .map(|(_, value)| value.trim())
        .filter(|value| is_run_id(value))
}

/// The headers as the propagator reads them, without `tracestate` (#360).
struct Headers<'a>(&'a HeaderMap);

const TRACESTATE: &str = "tracestate";

impl Extractor for Headers<'_> {
    fn get(&self, key: &str) -> Option<&str> {
        if key.eq_ignore_ascii_case(TRACESTATE) {
            return None;
        }
        self.0.get(key).and_then(|value| value.to_str().ok())
    }

    fn keys(&self) -> Vec<&str> {
        self.0
            .keys()
            .map(|name| name.as_str())
            .filter(|name| *name != TRACESTATE)
            .collect()
    }
}

/// Whether `value` is a run's id as the callers write it: `run_` and a UUID.
fn is_run_id(value: &str) -> bool {
    value
        .strip_prefix("run_")
        .is_some_and(|uuid| uuid::Uuid::try_parse(uuid).is_ok())
}

/// #332: every span opened in a call made by a run carries the run's id, as the callers' spans do (ADR-0038). The
/// context's baggage holds only what `caller_context` kept of the caller's: a run's id, nothing else (ADR-0014). A child
/// span opens in its parent's context, baggage included, so the spans of the use cases carry it as the request's does.
#[derive(Debug)]
struct RunIdSpanProcessor;

impl SpanProcessor for RunIdSpanProcessor {
    fn on_start(&self, span: &mut Span, cx: &Context) {
        if let Some(run) = cx.baggage().get(RUN_ID) {
            span.set_attribute(KeyValue::new(RUN_ID, run.clone()));
        }
    }

    fn on_end(&self, _: SpanData) {
        // The id is set when the span opens; nothing is left to do when it ends.
    }

    fn force_flush(&self) -> OTelSdkResult {
        Ok(())
    }

    fn shutdown_with_timeout(&self, _: Duration) -> OTelSdkResult {
        Ok(())
    }
}

/// Stand-ins for the exporter types when nothing is exported.
#[derive(Debug)]
pub struct NoSpans;

impl SpanExporter for NoSpans {
    async fn export(&self, _: Vec<SpanData>) -> OTelSdkResult {
        Ok(())
    }
}

#[derive(Debug)]
pub struct NoLogs;

impl LogExporter for NoLogs {
    async fn export(&self, _: opentelemetry_sdk::logs::LogBatch<'_>) -> OTelSdkResult {
        Ok(())
    }
}
