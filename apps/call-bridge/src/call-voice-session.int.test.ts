import { toPublicId } from "@agora/contracts";
import { expect, it, vi } from "vitest";
import { ADA, ATLAS, BOB, bridgeWith, CALL, NOVA, RATE, settle, silence, tone } from "./testing/bridge-scene.ts";
import { FakeSpeechTranscriber } from "./testing/fake-speech-transcriber.ts";
import { FakeSpeechToSpeech } from "./testing/fake-voice-session.ts";

// #1218 (ADR-0139): the agents' speech-to-speech voice in a call. The scenes of #1217 with the voice sessions on
// (faked): the model hears only the people and may take anything for work, but our gate decides who has the floor,
// the work is the Run's, and what the model says on its own is only the confirmation of a delegation we accepted.

const RUN_1 = toPublicId("run", "019a0000-0000-7000-8000-000000000001");
const RUN_2 = toPublicId("run", "019a0000-0000-7000-8000-000000000002");
const atlas = `token:${ATLAS.agentId}`;
const nova = `token:${NOVA.agentId}`;

/** A call with Atlas and Nova, their voice sessions on; their own confirmations heard unless `acknowledge` is false. */
async function inCall(heard: string[], acknowledge = true, duplex = false) {
  const voice = new FakeSpeechToSpeech();
  voice.duplex = duplex;
  const scene = bridgeWith(new FakeSpeechTranscriber().willHear(...heard), voice, acknowledge);
  scene.api.startCall(CALL, [ATLAS, NOVA]);
  await scene.bridge.reconcile();
  await vi.waitFor(() => expect(voice.sessions.map((one) => one.agentName)).toEqual(["Atlas", "Nova"]));
  return { ...scene, voice };
}

/** `who` asks something: a second of speech, then the silence that ends the turn, and its line written. */
async function ask(scene: Awaited<ReturnType<typeof inCall>>, who: string, lines: number) {
  scene.media.speak(who, { pcm: tone(1_000), sampleRate: RATE });
  scene.media.speak(who, { pcm: silence(1_000), sampleRate: RATE });
  await vi.waitFor(() => expect(scene.api.utterances).toHaveLength(lines));
}

const sounded = (voices: { token: string; kind: string }[], token: string) =>
  voices.filter((one) => one.token === token && one.kind === "audio").length;

// fails if: an agent called by name does not get the floor, the other agent's voice is heard, the reply is not said
// through the delegation, or what was said reaches the logs
it("gives the floor to the agent called by name: it confirms at once and says the Run's reply through its delegation", async () => {
  const scene = await inCall(["Atlas, when is the launch?"]);
  const { api, media, voice, bridge, records } = scene;

  scene.media.speak(ADA, { pcm: tone(1_000), sampleRate: RATE });
  // Both models take it for work before the line is written; only the line decides.
  voice.delegate("Atlas", "del_a");
  voice.delegate("Nova", "del_n");
  scene.media.speak(ADA, { pcm: silence(1_000), sampleRate: RATE });
  await vi.waitFor(() => expect(api.utterances).toHaveLength(1));

  // The sessions hear the people, never an agent's track.
  expect(voice.of("Atlas").heardBytes).toBeGreaterThan(0);
  const heard = voice.of("Nova").heardBytes;
  media.speak(ATLAS.agentId, { pcm: tone(200), sampleRate: RATE });
  expect(voice.of("Nova").heardBytes).toBe(heard);

  await vi.waitFor(() => expect(voice.of("Nova").refused).toEqual(["del_n"]), { timeout: 3_000 });
  expect(voice.of("Atlas").refused).toEqual([]);

  // Atlas's confirmation is heard; Nova's voice is not, whatever its model says.
  voice.talk("Atlas");
  voice.talk("Nova");
  await vi.waitFor(() => expect(sounded(media.voices, atlas)).toBe(1));
  expect(sounded(media.voices, nova)).toBe(0);

  // The call's workflow picked Atlas and its Run replied (already in the Room's log): said by the voice session.
  api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "The launch is on December 2.", triggerSeq: 1 });
  await vi.waitFor(() =>
    expect(voice.of("Atlas").answered).toEqual([{ delegationId: "del_a", text: "The launch is on December 2." }]),
  );
  await vi.waitFor(() => expect(sounded(media.voices, atlas)).toBe(2));
  // The reply ends when the model has been quiet a moment; then the room plays it to the end.
  await vi.waitFor(
    () => {
      media.heardToEnd(atlas);
      expect(api.ended).toEqual([{ callId: CALL, runId: RUN_1, outcome: "spoken" }]);
    },
    { timeout: 3_000 },
  );
  expect(scene.speech.said).toEqual([]);
  expect(sounded(media.voices, nova)).toBe(0);

  const spoken = records.find((record) => record.msg === "call reply spoken");
  expect(spoken?.fields).toMatchObject({ runId: RUN_1, agentId: ATLAS.agentId, live: true, model: "fake-live" });
  const delegations = records.filter((record) => record.msg === "call voice delegation").map((one) => one.fields);
  expect(delegations).toEqual([
    { callId: CALL, agentId: ATLAS.agentId, outcome: "accepted" },
    { callId: CALL, agentId: NOVA.agentId, outcome: "refused" },
    { callId: CALL, agentId: ATLAS.agentId, outcome: "answered" },
  ]);
  expect(records.find((record) => record.msg === "call voice acknowledged")?.fields).toHaveProperty(
    "speechToAcknowledgementMs",
  );
  expect(JSON.stringify(records)).not.toMatch(/launch/i);
  await bridge.stop();
  expect(voice.sessions.every((one) => one.closed)).toBe(true);
}, 10_000);

// fails if: a model that takes people talking to each other for work makes its agent heard (an undue entry), or a reply
// for an agent with no delegation is not said at all
it("turns down a delegation when nobody called the agent: its voice is never heard, and the pipeline says the reply", async () => {
  const scene = await inCall(["Bob, can someone check the numbers?"]);
  const { api, media, voice, speech, bridge } = scene;

  await ask(scene, ADA, 1);
  voice.delegate("Atlas", "del_a");
  voice.delegate("Nova", "del_n");
  voice.talk("Atlas");
  voice.talk("Nova");

  await vi.waitFor(
    () => {
      expect(voice.of("Atlas").refused).toEqual(["del_a"]);
      expect(voice.of("Nova").refused).toEqual(["del_n"]);
    },
    { timeout: 3_000 },
  );
  voice.talk("Atlas");
  expect(media.voices).toEqual([]);

  // The call's workflow may still pick an agent (its classifier); with no delegation, the pipeline's voice says it.
  api.handSpeech(CALL, { runId: RUN_1, agentId: NOVA.agentId, text: "I can check them.", triggerSeq: 1 });
  await vi.waitFor(() => expect(speech.said).toEqual(["I can check them."]));
  media.heardToEnd(nova);
  await vi.waitFor(() => expect(api.ended).toEqual([{ callId: CALL, runId: RUN_1, outcome: "spoken" }]));
  expect(voice.of("Nova").answered).toEqual([]);
  await bridge.stop();
}, 10_000);

// fails if: a person who starts to speak has to talk over an agent's confirmation
it("cuts an agent's confirmation as soon as a person starts to speak", async () => {
  const scene = await inCall(["Nova, what did we decide?"]);
  const { media, voice, bridge } = scene;
  // Ada is heard already (her transcription is open) when the agent confirms.
  media.speak(ADA, { pcm: silence(200), sampleRate: RATE });
  await settle();
  await ask(scene, BOB, 1);
  voice.delegate("Nova", "del_n");
  voice.talk("Nova");
  await vi.waitFor(() => expect(sounded(media.voices, nova)).toBe(1));

  media.speak(ADA, { pcm: tone(100), sampleRate: RATE });
  expect(media.voices.at(-1)).toEqual({ token: nova, kind: "cut" });
  voice.talk("Nova");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sounded(media.voices, nova)).toBe(1);
  await bridge.stop();
});

// fails if: a voice session that cannot open leaves the agent mute: its replies must still be said by the pipeline
it("says the replies by the pipeline when an agent's voice session cannot open", async () => {
  const voice = new FakeSpeechToSpeech();
  voice.refuseOpen = true;
  const scene = bridgeWith(new FakeSpeechTranscriber(), voice);
  scene.api.startCall(CALL, [ATLAS]);
  await scene.bridge.reconcile();
  await vi.waitFor(() => expect(scene.media.present()).toHaveLength(1));

  scene.api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "Here.", triggerSeq: 1 });
  await vi.waitFor(() => expect(scene.speech.said).toEqual(["Here."]));
  expect(scene.records.some((record) => record.msg === "call voice session not opened")).toBe(true);
  await scene.bridge.stop();
});

// fails if: by default the room hears anything the model says on its own, which is not in the Room's log
it("by default lets the room hear only the Run's reply, never the model's own confirmation", async () => {
  const scene = await inCall(["Atlas, when is the launch?"], false);
  const { api, media, voice, bridge } = scene;
  await ask(scene, ADA, 1);
  voice.delegate("Atlas", "del_a");
  voice.talk("Atlas");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(media.voices).toEqual([]);

  api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "On December 2.", triggerSeq: 1 });
  await vi.waitFor(() => expect(sounded(media.voices, atlas)).toBe(1));
  expect(voice.of("Atlas").answered).toEqual([{ delegationId: "del_a", text: "On December 2." }]);
  await bridge.stop();
});

// fails if: two agents' confirmations sound at once when a person calls one and then the other
it("lets one confirmation sound at a time: a later one, of another agent, stops the one before", async () => {
  const scene = await inCall(["Atlas, check the dates.", "Nova, check the budget."]);
  const { media, voice, bridge } = scene;
  await ask(scene, ADA, 1);
  voice.delegate("Atlas", "del_a");
  voice.talk("Atlas");
  await vi.waitFor(() => expect(sounded(media.voices, atlas)).toBe(1));

  await ask(scene, BOB, 2);
  voice.delegate("Nova", "del_n");
  expect(media.voices.at(-1)).toEqual({ token: atlas, kind: "cut" });
  voice.talk("Atlas");
  voice.talk("Nova");
  await vi.waitFor(() => expect(sounded(media.voices, nova)).toBe(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sounded(media.voices, atlas)).toBe(1);
  await bridge.stop();
});

// fails if: a voice session that drops when given the Run's reply leaves it unsaid, and still told as spoken
it("has the pipeline say the reply when the voice session is lost before its first sound", async () => {
  const scene = await inCall(["Atlas, when is the launch?"], false);
  const { api, media, voice, speech, bridge } = scene;
  await ask(scene, ADA, 1);
  voice.delegate("Atlas", "del_a");
  voice.loseOnAnswer = true;

  api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "On December 2.", triggerSeq: 1 });
  await vi.waitFor(() => expect(speech.said).toEqual(["On December 2."]));
  media.heardToEnd(atlas);
  await vi.waitFor(() => expect(api.ended).toEqual([{ callId: CALL, runId: RUN_1, outcome: "spoken" }]));
  await bridge.stop();
});

// fails if: a reply of one agent sounds while another agent's confirmation still sounds
it("stops a confirmation still sounding before a reply of another agent is said", async () => {
  const scene = await inCall(["Atlas, check the dates."]);
  const { api, media, voice, bridge } = scene;
  await ask(scene, ADA, 1);
  voice.delegate("Atlas", "del_a");
  voice.talk("Atlas");
  await vi.waitFor(() => expect(sounded(media.voices, atlas)).toBe(1));
  expect(media.isSounding(atlas)).toBe(true);

  // An earlier run of Nova replies while Atlas confirms.
  api.handSpeech(CALL, { runId: RUN_1, agentId: NOVA.agentId, text: "Done.", triggerSeq: 1 });
  await vi.waitFor(() => expect(media.isSounding(nova)).toBe(true));
  expect(media.isSounding(atlas)).toBe(false);
  const novaFirst = media.voices.findIndex((one) => one.token === nova && one.kind === "audio");
  const atlasCut = media.voices.findIndex((one) => one.token === atlas && one.kind === "cut");
  expect(atlasCut).toBeGreaterThanOrEqual(0);
  expect(atlasCut).toBeLessThan(novaFirst);
  voice.talk("Atlas");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sounded(media.voices, atlas)).toBe(1);
  await bridge.stop();
});

// #1264. fails if: the silence a full-duplex voice session keeps streaming after the reply holds the floor until a person
// speaks again, so the reply is told as interrupted and the other agent cannot be called meanwhile
it("ends a reply said by the voice session when its voice ends, though the session keeps streaming silence", async () => {
  const scene = await inCall(["Atlas, when is the launch?", "Nova, and the budget?"], false, true);
  const { api, media, voice, speech, bridge, records } = scene;
  await ask(scene, ADA, 1);
  voice.delegate("Atlas", "del_a");
  api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "On December 2.", triggerSeq: 1 });
  await vi.waitFor(() => expect(sounded(media.voices, atlas)).toBe(1));

  // Nobody speaks: the reply ends by itself once the room played it, and the silence after it never sounds.
  await vi.waitFor(
    () => {
      media.heardToEnd(atlas);
      expect(api.ended).toEqual([{ callId: CALL, runId: RUN_1, outcome: "spoken" }]);
    },
    { timeout: 3_000 },
  );
  expect(sounded(media.voices, atlas)).toBe(1);

  // The floor is free at once: the other agent, called next, says its reply through its own session.
  await ask(scene, BOB, 2);
  voice.delegate("Nova", "del_n");
  api.handSpeech(CALL, { runId: RUN_2, agentId: NOVA.agentId, text: "Within budget.", triggerSeq: 2 });
  await vi.waitFor(() => expect(sounded(media.voices, nova)).toBe(1));
  await vi.waitFor(
    () => {
      media.heardToEnd(nova);
      expect(api.ended).toHaveLength(2);
    },
    { timeout: 3_000 },
  );
  expect(api.ended[1]).toEqual({ callId: CALL, runId: RUN_2, outcome: "spoken" });
  expect(speech.said).toEqual([]);
  expect(JSON.stringify(records)).not.toMatch(/december|budget/i);
  await bridge.stop();
}, 10_000);

// #1264. fails if: a reply said by the voice session and cut by a person is told as spoken
it("still tells a reply said by the voice session as interrupted when a person speaks over it", async () => {
  const scene = await inCall(["Atlas, when is the launch?"], false, true);
  const { api, media, voice, bridge } = scene;
  await ask(scene, ADA, 1);
  voice.delegate("Atlas", "del_a");
  api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "On December 2.", triggerSeq: 1 });
  await vi.waitFor(() => expect(media.isSounding(atlas)).toBe(true));

  media.speak(BOB, { pcm: tone(200), sampleRate: RATE });
  await vi.waitFor(() => expect(api.ended).toEqual([{ callId: CALL, runId: RUN_1, outcome: "interrupted" }]));
  await bridge.stop();
});

// #1264. fails if: a quiet stretch of the reply, longer than the pause that ends it, is taken for its end and what the
// model says after it is dropped
it("keeps a reply said by the voice session open through a quiet stretch of it", async () => {
  const scene = await inCall(["Atlas, when is the launch?"], false, true);
  const { api, media, voice, bridge } = scene;
  // Loud, then 1.2 s quiet but not silent (RMS about 85), then loud again.
  voice.replyAudio = [tone(20, 1_000), ...Array.from({ length: 60 }, () => tone(20, 120)), tone(20, 1_000)];
  await ask(scene, ADA, 1);
  voice.delegate("Atlas", "del_a");
  api.handSpeech(CALL, { runId: RUN_1, agentId: ATLAS.agentId, text: "On December 2.", triggerSeq: 1 });

  await vi.waitFor(
    () => {
      media.heardToEnd(atlas);
      expect(api.ended).toEqual([{ callId: CALL, runId: RUN_1, outcome: "spoken" }]);
    },
    { timeout: 5_000 },
  );
  expect(sounded(media.voices, atlas)).toBe(62);
  await bridge.stop();
}, 10_000);
