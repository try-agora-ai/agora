import { toPublicId } from "@agora/contracts";
import { expect, it, vi } from "vitest";
import { ADA, ATLAS, bridgeWith, CALL, NOVA, RATE, settle, silence, tone } from "./testing/bridge-scene.ts";
import type { VoiceEvent } from "./testing/fake-media-room.ts";
import { FakeSpeechTranscriber } from "./testing/fake-speech-transcriber.ts";

// #1217 (ADR-0117, ADR-0140): the agents speak in the call through the voice bridge: each reply on its own agent's
// track, one voice at a time, and a person who starts to speak cuts the agent at once.

const RUN_1 = toPublicId("run", "019a0000-0000-7000-8000-000000000001");
const RUN_2 = toPublicId("run", "019a0000-0000-7000-8000-000000000002");
const atlas = `token:${ATLAS.agentId}`;
const nova = `token:${NOVA.agentId}`;

async function inCall(transcriber?: FakeSpeechTranscriber) {
  const scene = bridgeWith(transcriber);
  scene.api.startCall(CALL, [ATLAS, NOVA]);
  await scene.bridge.reconcile();
  await vi.waitFor(() => expect(scene.media.present()).toHaveLength(2));
  return scene;
}

/** Who sounded between each reply's first audio and its end or cut: never two at once. */
function overlaps(voices: VoiceEvent[]): string[] {
  const problems: string[] = [];
  let current: string | null = null;
  for (const event of voices) {
    if (event.kind === "audio") {
      if (current !== null && current !== event.token) problems.push(`${event.token} over ${current}`);
      current = event.token;
    } else if (event.token === current) {
      current = null;
    }
  }
  return problems;
}

// fails if: a reply is said by another agent than the one it is for, or its end is not told to the API
it("says a reply on its own agent's track, sentence by sentence, and tells the API it was spoken", async () => {
  const { api, media, speech, bridge, records } = await inCall();

  api.handSpeech(CALL, { runId: RUN_1, agentId: NOVA.agentId, text: "Yes. The deal closed on Monday.", triggerSeq: 3 });
  await vi.waitFor(() => expect(media.isSounding(nova)).toBe(true));
  expect(speech.said).toEqual(["Yes.", "The deal closed on Monday."]);
  expect(media.voices.filter((one) => one.kind === "audio").map((one) => one.token)).toEqual([nova, nova]);
  expect(api.ended).toEqual([]);

  media.heardToEnd(nova);
  await vi.waitFor(() => expect(api.ended).toEqual([{ callId: CALL, runId: RUN_1, outcome: "spoken" }]));
  // call-latency, without what was said.
  const spoken = records.find((record) => record.msg === "call reply spoken");
  expect(spoken?.fields).toMatchObject({ callId: CALL, runId: RUN_1, agentId: NOVA.agentId, outcome: "spoken" });
  expect(spoken?.fields).toHaveProperty("receivedToFirstAudioMs");
  expect(JSON.stringify(records)).not.toContain("deal closed");
  await bridge.stop();
});

// fails if: a second reply is said while the first still sounds: two agents talking over each other
it("never lets two agents sound at once: the next reply waits for the one being said", async () => {
  const { api, media, bridge } = await inCall();

  api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "I can take that.", triggerSeq: 3 });
  api.handSpeech(CALL, { runId: RUN_2, agentId: NOVA.agentId, text: "Me too.", triggerSeq: 4 });
  await vi.waitFor(() => expect(media.isSounding(atlas)).toBe(true));
  await settle();
  expect(media.isSounding(nova)).toBe(false);

  media.heardToEnd(atlas);
  await vi.waitFor(() => expect(media.isSounding(nova)).toBe(true));
  media.heardToEnd(nova);
  await vi.waitFor(() => expect(api.ended.map((one) => one.runId)).toEqual([RUN_1, RUN_2]));
  expect(overlaps(media.voices)).toEqual([]);
  await bridge.stop();
});

// fails if: the agent keeps talking over a person who began to speak, or the cut takes longer than a second of speech
it("cuts the agent's voice as soon as a person starts to speak, and tells the API it was interrupted", async () => {
  const { api, media, bridge, records } = await inCall(new FakeSpeechTranscriber().willHear("Wait, hold on"));
  // Ada is heard already (her transcription is open) when the agent speaks.
  media.speak(ADA, { pcm: silence(200), sampleRate: RATE });
  await settle();

  api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "Let me walk you through it.", triggerSeq: 3 });
  await vi.waitFor(() => expect(media.isSounding(atlas)).toBe(true));

  // 100 ms of her voice, much less than the second the cut may take.
  media.speak(ADA, { pcm: tone(100), sampleRate: RATE });
  expect(media.isSounding(atlas)).toBe(false);
  expect(media.voices.at(-1)).toEqual({ token: atlas, kind: "cut" });
  await vi.waitFor(() => expect(api.ended).toEqual([{ callId: CALL, runId: RUN_1, outcome: "interrupted" }]));
  expect(records.find((record) => record.msg === "call reply cut")?.fields).toMatchObject({ participant: ADA });

  // What she said is still written, as hers: the agents' next turn answers it.
  media.speak(ADA, { pcm: silence(1_000), sampleRate: RATE });
  await vi.waitFor(() => expect(api.utterances).toHaveLength(1));
  expect(api.utterances[0]).toMatchObject({ speaker: ADA, text: "Wait, hold on" });
  await bridge.stop();
});

// fails if: a voice that fails leaves the call's turn waiting forever, or stops the next reply from being said
it("tells the API a reply was not said when the voice fails, and says the next one", async () => {
  const { api, media, speech, bridge } = await inCall();
  speech.fail();

  api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "First.", triggerSeq: 3 });
  await vi.waitFor(() => expect(api.ended).toEqual([{ callId: CALL, runId: RUN_1, outcome: "failed" }]));

  api.handSpeech(CALL, { runId: RUN_2, agentId: NOVA.agentId, text: "Second.", triggerSeq: 4 });
  await vi.waitFor(() => expect(media.isSounding(nova)).toBe(true));
  media.heardToEnd(nova);
  await vi.waitFor(() => expect(api.ended.at(-1)).toEqual({ callId: CALL, runId: RUN_2, outcome: "spoken" }));
  await bridge.stop();
});

// fails if: the bridge leaving a call that ended keeps an agent talking in it, or never returns
it("stops the voice and leaves when the call ends while an agent speaks", async () => {
  const { api, media, bridge } = await inCall();
  api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "Still talking.", triggerSeq: 3 });
  await vi.waitFor(() => expect(media.isSounding(atlas)).toBe(true));

  api.endCall(CALL);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toEqual([]));
  expect(media.isSounding(atlas)).toBe(false);
  await bridge.stop();
});

// fails if: two agents of a call speak in the same voice, and the people cannot tell who is talking
it("gives each agent of the call a voice of its own", async () => {
  const { api, media, speech, bridge } = await inCall();
  api.handSpeech(CALL, { runId: RUN_1, agentId: NOVA.agentId, text: "Hi.", triggerSeq: 3 });
  await vi.waitFor(() => expect(media.isSounding(nova)).toBe(true));
  media.heardToEnd(nova);
  api.handSpeech(CALL, { runId: RUN_2, agentId: ATLAS.agentId, text: "Hello.", triggerSeq: 4 });
  await vi.waitFor(() => expect(media.isSounding(atlas)).toBe(true));
  media.heardToEnd(atlas);

  expect(speech.openedWith).toEqual(["second", "first"]);
  await bridge.stop();
});

// fails if: a reply handed twice (a step retried after its hand-off) is said twice
it("says a run's reply once, even when the API hands it again", async () => {
  const { api, media, speech, bridge } = await inCall();
  api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "Once.", triggerSeq: 3 });
  await vi.waitFor(() => expect(media.isSounding(atlas)).toBe(true));
  media.heardToEnd(atlas);
  await vi.waitFor(() => expect(api.ended).toHaveLength(1));

  api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "Once.", triggerSeq: 3 });
  await vi.waitFor(() => expect(api.ended).toHaveLength(2));

  expect(speech.said).toEqual(["Once."]);
  expect(api.ended.map((one) => one.outcome)).toEqual(["spoken", "spoken"]);
  await bridge.stop();
});

// fails if: a turn the API failed to take once is lost, and the agents never hear the question
it("sends a turn again when the API fails to take it", async () => {
  const { api, media, bridge } = await inCall(new FakeSpeechTranscriber().willHear("Atlas, are you there?"));
  api.failPosts = 1;

  media.speak(ADA, { pcm: tone(1_000), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(1_000), sampleRate: RATE });

  await vi.waitFor(() => expect(api.utterances).toHaveLength(1), { timeout: 3_000 });
  expect(api.utterances[0]).toMatchObject({ speaker: ADA, text: "Atlas, are you there?" });
  await bridge.stop();
});
