import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";

class MemoryReader extends MetricReader {
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * #709 review: the metrics the process records, kept in memory for a test that reads them, as the collector would get
 * them. Call it before anything is recorded: a counter is bound to the provider of its first use.
 */
export function recordMetricsInMemory() {
  const reader = new MemoryReader();
  metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
  /** Each point of the metric `name`: its attributes and its value. */
  return async (name: string) => {
    const { resourceMetrics } = await reader.collect();
    return resourceMetrics.scopeMetrics
      .flatMap((scope) => scope.metrics)
      .filter((metric) => metric.descriptor.name === name)
      .flatMap((metric) => metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })));
  };
}
