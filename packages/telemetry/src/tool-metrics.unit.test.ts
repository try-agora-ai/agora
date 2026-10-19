import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { recordReplyCitations, recordToolCall } from "./tool-metrics.ts";

class TestReader extends MetricReader {
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
}

const reader = new TestReader();
metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));

async function points() {
  const { resourceMetrics } = await reader.collect();
  return resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .flatMap((metric) =>
      metric.dataPoints.map((point) => ({
        name: metric.descriptor.name,
        attributes: point.attributes,
        value: point.value,
      })),
    );
}

// fails if: the calls of a tool are not counted by tool and result, the citations of a reply and the marks dropped
// from it are not counted, or any count carries anything else (ADR-0014) (#250)
it("the calls of a tool are counted by tool and result, and a reply's citations and dropped marks by count only", async () => {
  recordToolCall("search_library", "found");
  recordToolCall("search_library", "found");
  recordToolCall("search_library", "empty");
  recordToolCall("search_library", "failed");
  recordReplyCitations({ cited: 2, dropped: 1 });
  recordReplyCitations({ cited: 1, dropped: 0 });

  expect(await points()).toEqual([
    {
      name: "agora.run.tool.call.count",
      attributes: { "gen_ai.tool.name": "search_library", "agora.tool.result": "found" },
      value: 2,
    },
    {
      name: "agora.run.tool.call.count",
      attributes: { "gen_ai.tool.name": "search_library", "agora.tool.result": "empty" },
      value: 1,
    },
    {
      name: "agora.run.tool.call.count",
      attributes: { "gen_ai.tool.name": "search_library", "agora.tool.result": "failed" },
      value: 1,
    },
    { name: "agora.run.citation.count", attributes: {}, value: 3 },
    { name: "agora.run.citation.dropped", attributes: {}, value: 1 },
  ]);
});
