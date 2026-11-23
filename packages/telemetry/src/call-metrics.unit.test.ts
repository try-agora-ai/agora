import { expect, it } from "vitest";
import { recordCallReplyHop, recordCallVoiceDelegation } from "./call-metrics.ts";
import { recordMetricsInMemory } from "./testing/metrics.ts";

// fails if: a hop of a spoken reply is not recorded under its own name, in seconds, or carries anything else
it("each hop of a spoken reply in a call is recorded in seconds, by hop and nothing else", async () => {
  const metricOf = recordMetricsInMemory();
  recordCallReplyHop("total", 2_500);
  recordCallReplyHop("total", 1_500);
  recordCallReplyHop("received_to_first_audio", 400);

  const [metric] = await metricOf("agora.call.reply.hop.duration");
  expect(metric).toMatchObject({ meter: "@agora/telemetry", unit: "s" });
  expect(metric?.points.map((point) => ({ attributes: point.attributes, value: point.value }))).toMatchObject([
    { attributes: { "agora.call.reply.hop": "total" }, value: { count: 2, sum: 4 } },
    { attributes: { "agora.call.reply.hop": "received_to_first_audio" }, value: { count: 1, sum: 0.4 } },
  ]);
  // #1219: buckets of a spoken reply's seconds, so the p50 and p95 of a call read in Grafana; the SDK's default
  // boundaries (0, 5, 10, 25… meant for milliseconds) put every reply between 0 and 10 s in two buckets.
  const [total] = metric?.points ?? [];
  expect(total?.value).toMatchObject({
    buckets: { boundaries: [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 15, 20, 30] },
  });
});

// fails if: a delegation of the speech-to-speech voice is not counted by its outcome, or carries anything else
it("each delegation of an agent's speech-to-speech voice is counted by what became of it, and nothing else", async () => {
  const metricOf = recordMetricsInMemory();
  recordCallVoiceDelegation("accepted");
  recordCallVoiceDelegation("refused");
  recordCallVoiceDelegation("refused");

  const [metric] = await metricOf("agora.call.voice.delegation.count");
  expect(metric?.points.map((point) => ({ attributes: point.attributes, value: point.value }))).toEqual([
    { attributes: { "agora.call.voice.delegation.outcome": "accepted" }, value: 1 },
    { attributes: { "agora.call.voice.delegation.outcome": "refused" }, value: 2 },
  ]);
});
