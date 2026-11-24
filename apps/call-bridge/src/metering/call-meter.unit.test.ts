import { expect, it } from "vitest";
import { createCallMeter } from "./call-meter.ts";

// #1339 (ADR-0155): the bridge's meter of a call, by the minute (UTC).

const T0 = Date.parse("2026-11-24T10:00:00.000Z");

// fails if: a stretch that crosses the turn of a minute is counted in one minute only, or a minute under way is sent
it("splits a stretch at the turn of the minute, and keeps the minute under way until it ends", () => {
  const meter = createCallMeter();
  meter.start("call_session", "agent_a", T0 + 45_000);

  expect(meter.take(T0 + 70_000, false)).toEqual([
    { source: "call_session", participant: "agent_a", windowStart: "2026-11-24T10:00:00.000Z", ms: 15_000 },
  ]);
  meter.stop("call_session", "agent_a", T0 + 80_000);
  expect(meter.take(T0 + 90_000, false)).toEqual([]);
  expect(meter.take(T0 + 90_000, true)).toEqual([
    { source: "call_session", participant: "agent_a", windowStart: "2026-11-24T10:01:00.000Z", ms: 20_000 },
  ]);
});

// fails if: audio is counted in another minute than the one it was sent in, under another participant, or past a minute
it("adds each participant's audio to the minute it was sent in, a minute at most", () => {
  const meter = createCallMeter();
  meter.add("call_transcription", "user_a", 1_500, T0 + 59_000);
  meter.add("call_transcription", "user_a", 500, T0 + 59_500);
  meter.add("call_transcription", "user_b", 70_000, T0 + 10_000);
  meter.add("call_voice", "agent_a", 250, T0 + 61_000);

  expect(meter.take(T0 + 120_000, false)).toEqual([
    { source: "call_transcription", participant: "user_a", windowStart: "2026-11-24T10:00:00.000Z", ms: 2_000 },
    { source: "call_transcription", participant: "user_b", windowStart: "2026-11-24T10:00:00.000Z", ms: 60_000 },
    { source: "call_voice", participant: "agent_a", windowStart: "2026-11-24T10:01:00.000Z", ms: 250 },
  ]);
  expect(meter.take(T0 + 180_000, true)).toEqual([]);
});
