import { type MeterProvider as ApiMeterProvider, type Meter, metrics } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";

let recording: ApiMeterProvider = metrics.getMeterProvider();
let routing = false;

/** A meter whose instruments send each record to the same instrument of the provider recording at that moment. */
function routedMeter(...identity: Parameters<ApiMeterProvider["getMeter"]>): Meter {
  const meter = () => recording.getMeter(...identity);
  return {
    createCounter: (metric, about) => ({
      add: (...record) =>
        meter()
          .createCounter(metric, about)
          .add(...record),
    }),
    createUpDownCounter: (metric, about) => ({
      add: (...record) =>
        meter()
          .createUpDownCounter(metric, about)
          .add(...record),
    }),
    createHistogram: (metric, about) => ({
      record: (...record) =>
        meter()
          .createHistogram(metric, about)
          .record(...record),
    }),
    createGauge: (metric, about) => ({
      record: (...record) =>
        meter()
          .createGauge(metric, about)
          .record(...record),
    }),
    createObservableCounter: (...args) => meter().createObservableCounter(...args),
    createObservableUpDownCounter: (...args) => meter().createObservableUpDownCounter(...args),
    createObservableGauge: (...args) => meter().createObservableGauge(...args),
    addBatchObservableCallback: (...args) => meter().addBatchObservableCallback(...args),
    removeBatchObservableCallback: (...args) => meter().removeBatchObservableCallback(...args),
  };
}

/**
 * #819: with `isolate: false` a test file shares the process with those before it, and the telemetry keeps each counter
 * from its first use, bound to the provider of that moment. Called before any test file, in the setup of a package that
 * reads its metrics, it keeps one global provider for the whole process, which sends each record to the test's.
 */
export function routeMetricsToTests(): void {
  if (routing) return;
  routing = true;
  metrics.disable();
  metrics.setGlobalMeterProvider({ getMeter: routedMeter });
}

/**
 * #709 review: the metrics the process records, kept in memory for a test that reads them, as the collector would get
 * them. Each call starts from nothing: what the earlier files of this process recorded stays with their provider.
 */
export function recordMetricsInMemory() {
  routeMetricsToTests();
  // Read on demand by `collect`; its own export, an hour apart, never comes in a test.
  const reader = new PeriodicExportingMetricReader({
    exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
    exportIntervalMillis: 3_600_000,
  });
  recording = new MeterProvider({ readers: [reader] });
  /** The metric `name` as recorded: its meter, unit, description and points, each by attributes and value. */
  return async (name: string) => {
    const { resourceMetrics } = await reader.collect();
    return resourceMetrics.scopeMetrics.flatMap((scope) =>
      scope.metrics
        .filter((metric) => metric.descriptor.name === name)
        .map((metric) => ({
          meter: scope.scope.name,
          unit: metric.descriptor.unit,
          description: metric.descriptor.description,
          points: metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })),
        })),
    );
  };
}
