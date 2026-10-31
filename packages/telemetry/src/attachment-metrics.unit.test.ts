import { expect, it } from "vitest";
import { recordAttachmentUpload } from "./attachment-metrics.ts";
import { recordMetricsInMemory } from "./testing/metrics.ts";

// fails if: a file sent with a message is not counted by its outcome, or the count carries anything else (ADR-0014)
it("each file sent with a message is counted by its outcome, and by nothing else", async () => {
  // Before anything is counted: the count is bound to the provider of its first use.
  const metricOf = recordMetricsInMemory();
  recordAttachmentUpload("accepted");
  recordAttachmentUpload("accepted");
  recordAttachmentUpload("file_too_large");

  expect(await metricOf("agora.room.attachment.upload.count")).toEqual([
    {
      meter: "@agora/telemetry",
      unit: "{file}",
      description: "Files sent with the Rooms' messages, by outcome",
      points: [
        { attributes: { "agora.room.attachment.upload.outcome": "accepted" }, value: 2 },
        { attributes: { "agora.room.attachment.upload.outcome": "file_too_large" }, value: 1 },
      ],
    },
  ]);
  expect(await metricOf("agora.another.count")).toEqual([]);
});
