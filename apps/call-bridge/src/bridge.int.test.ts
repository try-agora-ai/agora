import { toPublicId } from "@agora/contracts";
import { createJsonLogger, type LogRecord } from "@agora/domain/logger";
import { expect, it, vi } from "vitest";
import { createBridge } from "./bridge.ts";
import { FakeAgoraApi } from "./testing/fake-agora-api.ts";
import { FakeMediaRoom } from "./testing/fake-media-room.ts";
import { FakeSpeechTranscriber } from "./testing/fake-speech-transcriber.ts";

// #1216 (ADR-0140): the call's voice bridge against fakes of the API, the media server and the transcriber: the agents
// of each call enter it with their own tokens, the people are heard each on their own track, and the agents' tracks
// are never heard.

const RATE = 24_000;
const CALL = toPublicId("call", "019a0000-0000-7000-8000-0000000000ca");
const ADA = toPublicId("user", "019a0000-0000-7000-8000-0000000000ad");
const BOB = toPublicId("user", "019a0000-0000-7000-8000-0000000000bb");
const ATLAS = { agentId: toPublicId("agent", "019a0000-0000-7000-8000-0000000000a7"), name: "Atlas" };
const NOVA = { agentId: toPublicId("agent", "019a0000-0000-7000-8000-00000000000b"), name: "Nova" };

/** `ms` of a 440 Hz tone, loud enough to be speech, or of silence. */
function tone(ms: number, amplitude = 6_000): Uint8Array {
  const samples = Math.round((RATE * ms) / 1000);
  const pcm = new Uint8Array(samples * 2);
  const view = new DataView(pcm.buffer);
  for (let i = 0; i < samples; i += 1) {
    view.setInt16(i * 2, Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / RATE)), true);
  }
  return pcm;
}
const silence = (ms: number) => tone(ms, 0);

function bridgeWith(transcriber = new FakeSpeechTranscriber()) {
  const api = new FakeAgoraApi();
  const media = new FakeMediaRoom();
  const records: LogRecord[] = [];
  let now = 1_000_000;
  const bridge = createBridge({
    api,
    media,
    transcriber,
    logger: createJsonLogger({ write: () => undefined, forward: (record) => records.push(record) }),
    now: () => now,
  });
  return {
    api,
    media,
    transcriber,
    bridge,
    records,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

/** Lets the sessions started by a reconcile take their steps (joining is asynchronous). */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

// fails if: the agents share a participant, none listens, or more than one transcribes the same people
it("brings each agent of a call in as a participant of its own, and only the first one listens", async () => {
  const { api, media, bridge } = bridgeWith();
  api.startCall(CALL, [ATLAS, NOVA]);

  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(2));

  expect(media.joined.map(({ token, listens }) => ({ token, listens }))).toEqual([
    { token: `token:${ATLAS.agentId}`, listens: true },
    { token: `token:${NOVA.agentId}`, listens: false },
  ]);
  await bridge.reconcile();
  expect(api.joins).toBe(1);
  await bridge.stop();
});

// fails if: a person's turn is written under someone else, or an agent's voice is transcribed
it("writes a person's turn as theirs, and never hears an agent's track", async () => {
  const { api, media, transcriber, bridge, records } = bridgeWith(new FakeSpeechTranscriber().willHear("Shall we?"));
  api.startCall(CALL, [ATLAS, NOVA]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(2));

  media.speak(ATLAS.agentId, { pcm: tone(1_000), sampleRate: RATE });
  media.speak(ATLAS.agentId, { pcm: silence(1_000), sampleRate: RATE });
  media.speak(ADA, { pcm: tone(1_000), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(1_000), sampleRate: RATE });

  await vi.waitFor(() => expect(api.utterances).toHaveLength(1));
  expect(api.utterances[0]).toMatchObject({ callId: CALL, speaker: ADA, text: "Shall we?" });
  expect(transcriber.sessions).toHaveLength(1);
  // Latency per hop, and never the text.
  const written = records.find((record) => record.msg === "call turn written");
  expect(written?.fields).toMatchObject({ callId: CALL, written: true, seq: 1, model: "fake-transcribe" });
  expect(typeof written?.fields.endToTextMs).toBe("number");
  expect(JSON.stringify(records)).not.toContain("Shall we?");
  await bridge.stop();
});

// fails if: a turn the API did not write is reported as written, or a failure stops the next turns
it("keeps listening after a turn the API did not write", async () => {
  const { api, media, bridge, records } = bridgeWith(new FakeSpeechTranscriber().willHear("Hi", "Hello"));
  api.startCall(CALL, [ATLAS]);
  api.strangers.add(BOB);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(1));

  media.speak(BOB, { pcm: tone(800), sampleRate: RATE });
  media.speak(BOB, { pcm: silence(1_000), sampleRate: RATE });
  await vi.waitFor(() =>
    expect(records.some((r) => r.msg === "call turn written" && r.fields.written === false)).toBe(true),
  );
  media.speak(ADA, { pcm: tone(800), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(1_000), sampleRate: RATE });

  await vi.waitFor(() => expect(api.utterances.map((one) => one.speaker)).toEqual([ADA]));
  await bridge.stop();
});

// fails if: an agent that cannot enter keeps the others out, or leaves the call with nobody listening
it("brings the other agents in when one cannot enter, and the next one listens", async () => {
  const { api, media, bridge } = bridgeWith();
  api.startCall(CALL, [ATLAS, NOVA]);
  media.refuse.add(`token:${ATLAS.agentId}`);

  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toEqual([`token:${NOVA.agentId}`]));
  expect(media.joined[0]?.listens).toBe(true);
  await bridge.stop();
});

// fails if: the agents stay in a call that ended, or a room that closed is never entered again
it("leaves a call that ended, and comes back to a call whose room took it out", async () => {
  const { api, media, bridge, advance } = bridgeWith();
  api.startCall(CALL, [ATLAS]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(1));

  media.closeRoom();
  await vi.waitFor(async () => {
    await settle();
    await bridge.reconcile();
    expect(api.joins).toBe(1);
  });
  advance(10_000);
  await bridge.reconcile();
  await vi.waitFor(() => expect(api.joins).toBe(2));
  await vi.waitFor(() => expect(media.joined.map((one) => one.left)).toEqual([true, false]));

  api.endCall(CALL);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.joined.every((one) => one.left)).toBe(true));
  await bridge.stop();
});

// fails if: a person whose track stopped and came back has their next turn taken for one already written (#1216)
it("writes the turns of a person whose track came back, each once", async () => {
  const { api, media, bridge } = bridgeWith(new FakeSpeechTranscriber().willHear("Before", "After"));
  api.startCall(CALL, [ATLAS]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(1));

  media.speak(ADA, { pcm: tone(800), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(1_000), sampleRate: RATE });
  await vi.waitFor(() => expect(api.utterances).toHaveLength(1));
  media.stop(ADA);
  media.speak(ADA, { pcm: tone(800), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(1_000), sampleRate: RATE });

  await vi.waitFor(() => expect(api.utterances.map((one) => one.text)).toEqual(["Before", "After"]));
  await bridge.stop();
});

// fails if: a person stays unheard after their transcription session was lost, while their track goes on (#1216)
it("hears a person again after their transcription session was lost", async () => {
  const { api, media, transcriber, bridge } = bridgeWith(new FakeSpeechTranscriber().willHear("Back again"));
  api.startCall(CALL, [ATLAS]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(1));

  media.speak(ADA, { pcm: silence(100), sampleRate: RATE });
  await vi.waitFor(() => expect(transcriber.sessions).toHaveLength(1));
  await settle();
  transcriber.lose(0);
  media.speak(ADA, { pcm: tone(800), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(1_000), sampleRate: RATE });

  await vi.waitFor(() => expect(api.utterances.map((one) => one.text)).toEqual(["Back again"]));
  expect(transcriber.sessions.map((one) => one.closed)).toEqual([true, false]);
  await bridge.stop();
});

// fails if: an agent that could not enter at first stays out of the call while the others are in it (#1216)
it("brings in later an agent that could not enter at first, and keeps the others in", async () => {
  const { api, media, bridge, advance } = bridgeWith();
  api.startCall(CALL, [ATLAS, NOVA]);
  media.refuse.add(`token:${ATLAS.agentId}`);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toEqual([`token:${NOVA.agentId}`]));

  media.refuse.clear();
  await bridge.reconcile();
  expect(media.present()).toEqual([`token:${NOVA.agentId}`]);
  advance(10_000);
  await bridge.reconcile();

  await vi.waitFor(() => expect(media.present()).toEqual([`token:${NOVA.agentId}`, `token:${ATLAS.agentId}`]));
  expect(media.joined.map((one) => one.listens)).toEqual([true, false]);
  await bridge.stop();
});

// fails if: an agent whose retried join ends after the call's session ended stays in the room alone (#1216)
it("takes out an agent whose retried join ends after the session ended", async () => {
  const { api, media, bridge, advance } = bridgeWith();
  api.startCall(CALL, [ATLAS, NOVA]);
  media.refuse.add(`token:${ATLAS.agentId}`);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toEqual([`token:${NOVA.agentId}`]));

  media.refuse.clear();
  const release = media.hold(`token:${ATLAS.agentId}`);
  advance(10_000);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.waiting(`token:${ATLAS.agentId}`)).toBe(true));
  const stopping = bridge.stop();
  release();
  await stopping;

  expect(media.present()).toEqual([]);
});
