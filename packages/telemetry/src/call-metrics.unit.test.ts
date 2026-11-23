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
