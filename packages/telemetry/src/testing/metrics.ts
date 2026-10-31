import { metrics } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";

/**
 * #709 review: the metrics the process records, kept in memory for a test that reads them, as the collector would get
 * them. Call it before anything is recorded: a counter is bound to the provider of its first use.
 */
export function recordMetricsInMemory() {
  // Read on demand by `collect`; its own export, an hour apart, never comes in a test.
  const reader = new PeriodicExportingMetricReader({
    exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
    exportIntervalMillis: 3_600_000,
  });
  metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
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
