import { toPublicId } from "@agora/contracts";
import { expect, it, vi } from "vitest";
import { ADA, ATLAS, bridgeWith, CALL, NOVA, RATE, silence, tone } from "./testing/bridge-scene.ts";
import { FakeSpeechTranscriber } from "./testing/fake-speech-transcriber.ts";
import { FakeSpeechToSpeech } from "./testing/fake-voice-session.ts";

// #1339 (ADR-0155): the bridge measures what a call uses by the minute (a person's speech sent to the transcription,
// an agent's reply said by the pipeline, an agent's voice session open) and reports each minute once it ends. The
// scene's clock starts at 1,000,000 ms: 16 min 40 s past the epoch, 20 s before a minute ends.

const RUN_1 = toPublicId("run", "019a0000-0000-7000-8000-000000000001");
const MINUTE_0 = new Date(960_000).toISOString();
const MINUTE_1 = new Date(1_020_000).toISOString();
const MINUTE_2 = new Date(1_080_000).toISOString();

const minutes = (
  reports: Array<{ windows: Array<{ source: string; participant: string; windowStart: string; ms: number }> }>,
) =>
  reports
    .flatMap((one) => one.windows)
    .sort((a, b) =>
      `${a.windowStart}${a.source}${a.participant}`.localeCompare(`${b.windowStart}${b.source}${b.participant}`),
    );

// fails if: a person's speech or an agent's reply is not counted in its minute, a minute is sent before it ended, or a
// report that failed loses its minutes
it("reports each minute once it ends: a person's speech and an agent's reply, again after a failed report", async () => {
  const scene = bridgeWith(new FakeSpeechTranscriber().willHear("Nova, did the deal close?"));
  scene.api.startCall(CALL, [ATLAS, NOVA]);
  await scene.bridge.reconcile();
  await vi.waitFor(() => expect(scene.media.present()).toHaveLength(2));

  scene.media.speak(ADA, { pcm: tone(1_000), sampleRate: RATE });
  scene.media.speak(ADA, { pcm: silence(1_000), sampleRate: RATE });
  await vi.waitFor(() => expect(scene.api.utterances).toHaveLength(1));
  scene.api.handSpeech(CALL, { runId: RUN_1, agentId: NOVA.agentId, text: "Yes. It closed on Monday.", triggerSeq: 1 });
  await vi.waitFor(() => expect(scene.media.isSounding(`token:${NOVA.agentId}`)).toBe(true));
  scene.media.heardToEnd(`token:${NOVA.agentId}`);
  await vi.waitFor(() => expect(scene.api.ended).toHaveLength(1));

  await scene.bridge.reconcile();
  expect(scene.api.usage).toEqual([]);

  scene.advance(30_000);
  scene.api.failUsage = 1;
  await scene.bridge.reconcile();
  await vi.waitFor(() => expect(scene.records.some((one) => one.msg === "call usage not reported")).toBe(true));
  expect(scene.api.usage).toEqual([]);
  await scene.bridge.reconcile();
  await vi.waitFor(() => expect(scene.api.usage).toHaveLength(1));

  const transcribed = minutes(scene.api.usage).find((one) => one.source === "call_transcription");
  expect(minutes(scene.api.usage).map(({ ms: _ms, ...one }) => one)).toEqual([
    { source: "call_transcription", participant: ADA, windowStart: MINUTE_0 },
    // Two sentences of 100 ms of the fake voice.
    { source: "call_voice", participant: NOVA.agentId, windowStart: MINUTE_0 },
  ]);
  expect(minutes(scene.api.usage).find((one) => one.source === "call_voice")?.ms).toBe(200);
  // Only speech is sent to the transcription: about the second spoken, never the silence that ended it.
  expect(transcribed?.ms).toBeGreaterThan(900);
  expect(transcribed?.ms).toBeLessThan(1_700);
  expect(JSON.stringify(scene.records)).not.toContain("did the deal close");
  await scene.bridge.stop();
});

// fails if: an agent's voice session is not counted for the time it is open, minute by minute, or the last minute of a
// call that ended is never sent
it("counts each voice session's open time by the minute, and sends the last minute when the call ends", async () => {
  const voice = new FakeSpeechToSpeech();
  const scene = bridgeWith(new FakeSpeechTranscriber(), voice);
  scene.api.startCall(CALL, [ATLAS]);
  await scene.bridge.reconcile();
  await vi.waitFor(() => expect(voice.sessions).toHaveLength(1));

  scene.advance(80_000);
  await scene.bridge.reconcile();
  await vi.waitFor(() => expect(scene.api.usage).toHaveLength(1));
  scene.advance(10_000);
  scene.api.endCall(CALL);
  await scene.bridge.reconcile();
  await vi.waitFor(() => expect(scene.media.present()).toHaveLength(0));
  // The bridge polls: the call's last minutes go once its session is out.
  await vi.waitFor(async () => {
    await scene.bridge.reconcile();
    expect(scene.api.usage).toHaveLength(2);
  });

  expect(minutes(scene.api.usage)).toEqual([
    { source: "call_session", participant: ATLAS.agentId, windowStart: MINUTE_0, ms: 20_000 },
    { source: "call_session", participant: ATLAS.agentId, windowStart: MINUTE_1, ms: 60_000 },
    { source: "call_session", participant: ATLAS.agentId, windowStart: MINUTE_2, ms: 10_000 },
  ]);
  await scene.bridge.stop();
});

// fails if: the bridge keeps the agents in the call (and the listening on) once the API says they must leave
it("takes the agents out of the call, and stops listening, when the API answers that they must leave", async () => {
  const voice = new FakeSpeechToSpeech();
  const scene = bridgeWith(new FakeSpeechTranscriber(), voice);
  scene.api.startCall(CALL, [ATLAS]);
  await scene.bridge.reconcile();
  await vi.waitFor(() => expect(voice.sessions).toHaveLength(1));

  scene.api.leave = true;
  scene.advance(30_000);
  await scene.bridge.reconcile();

  await vi.waitFor(() => expect(scene.media.present()).toHaveLength(0));
  expect(voice.sessions[0]?.closed).toBe(true);
  await scene.bridge.stop();
});

// fails if: a call that went quiet after running out of credits keeps its agents (and its listening) past the grace,
// because the bridge only asks the API when it has a minute of use to send (#1339)
it("asks the API once a minute even with nothing used, and takes the agents out when it says so", async () => {
  const scene = bridgeWith(new FakeSpeechTranscriber());
  scene.api.startCall(CALL, [ATLAS]);
  await scene.bridge.reconcile();
  await vi.waitFor(() => expect(scene.media.present()).toHaveLength(1));

  scene.api.leave = true;
  scene.advance(60_000);
  await scene.bridge.reconcile();

  await vi.waitFor(() => expect(scene.media.present()).toHaveLength(0));
  expect(scene.api.usage).toEqual([{ callId: CALL, windows: [] }]);
  await scene.bridge.stop();
});
