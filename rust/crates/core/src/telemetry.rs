//! Traces, logs and metrics over OTLP/HTTP (ADR-0033), as the service `agora-core`, and JSON logs on stdout. Spans
//! and log lines carry counts, durations and ids, never the text of a document, a title or a query (ADR-0014): no
//! span or event of ours records them, and the libraries that could (sqlx, hyper, tonic) only log warnings. The PDF
//! readers (pdf-extract, lopdf) write through the `log` crate, the glyphs they read included; the process installs no
//! `log` bridge (`tracing-log`, `SubscriberInitExt::init`), so those records go nowhere, and must keep going nowhere.

use std::time::Duration;

use opentelemetry::trace::TracerProvider as _;
use opentelemetry_appender_tracing::layer::OpenTelemetryTracingBridge;
use opentelemetry_sdk::Resource;
use opentelemetry_sdk::logs::{LogExporter, SdkLoggerProvider};
use opentelemetry_sdk::metrics::SdkMeterProvider;
use opentelemetry_sdk::trace::{SdkTracerProvider, SpanExporter};
use tracing::Subscriber;
use tracing_subscriber::EnvFilter;
use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::layer::SubscriberExt;

const SERVICE_NAME: &str = "agora-core";
/// Libraries whose debug output can carry statements, headers or payloads stay at warnings.
const DEFAULT_FILTER: &str = "info,sqlx=warn,hyper=warn,h2=warn,tonic=warn,reqwest=warn,tower=warn,opentelemetry=warn";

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

/// Stand-ins for the exporter types when nothing is exported.
#[derive(Debug)]
pub struct NoSpans;

impl SpanExporter for NoSpans {
    async fn export(&self, _: Vec<opentelemetry_sdk::trace::SpanData>) -> opentelemetry_sdk::error::OTelSdkResult {
        Ok(())
    }
}

#[derive(Debug)]
pub struct NoLogs;

impl LogExporter for NoLogs {
    async fn export(&self, _: opentelemetry_sdk::logs::LogBatch<'_>) -> opentelemetry_sdk::error::OTelSdkResult {
        Ok(())
    }
}
