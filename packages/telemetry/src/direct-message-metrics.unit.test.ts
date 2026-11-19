import { expect, it } from "vitest";
import { recordDirectMessageOpened } from "./direct-message-metrics.ts";
import { recordMetricsInMemory } from "./testing/metrics.ts";

const counted = recordMetricsInMemory();

// fails if: an opened direct message is not counted by whether it was created or found, or the count carries a person,
// the workspace or anything else (ADR-0014)
it("each direct message opened is counted by its result, and by nothing else", async () => {
  recordDirectMessageOpened("created");
  recordDirectMessageOpened("found");
  recordDirectMessageOpened("found");

  expect(await counted("agora.direct_message.opened")).toEqual([
    {
      meter: "@agora/telemetry",
      unit: "{direct_message}",
      description: "Direct messages opened, by whether each was created or found",
      points: [
        { attributes: { "agora.direct_message.result": "created" }, value: 1 },
        { attributes: { "agora.direct_message.result": "found" }, value: 2 },
      ],
    },
  ]);
});
