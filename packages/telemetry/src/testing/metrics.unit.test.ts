import { metrics } from "@opentelemetry/api";
import { expect, it } from "vitest";
import { recordMetricsInMemory, routeMetricsToTests } from "./metrics.ts";

// fails if: a counter kept from before the recording goes on counting nowhere, which is what a later test file in the
// same worker would read when an earlier one used the counter first (#819)
it("a counter kept from an earlier file records in the recording of the current one", async () => {
  routeMetricsToTests();
  const kept = metrics.getMeter("@agora/telemetry").createCounter("kept.count");

  const earlier = recordMetricsInMemory();
  kept.add(1);
  const later = recordMetricsInMemory();
  kept.add(2);

  expect((await earlier("kept.count")).flatMap((metric) => metric.points)).toEqual([{ attributes: {}, value: 1 }]);
  expect((await later("kept.count")).flatMap((metric) => metric.points)).toEqual([{ attributes: {}, value: 2 }]);
});
