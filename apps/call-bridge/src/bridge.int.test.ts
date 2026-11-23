import { expect, it, vi } from "vitest";
import { ADA, ATLAS, BOB, bridgeWith, CALL, NOVA, RATE, settle, silence, tone } from "./testing/bridge-scene.ts";
import { FakeSpeechTranscriber } from "./testing/fake-speech-transcriber.ts";

// #1216 (ADR-0140): the call's voice bridge against fakes of the API, the media server and the transcriber: the agents
// of each call enter it with their own tokens, the people are heard each on their own track, and the agents' tracks
// are never heard.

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

// fails if: a person stays unheard after their transcription session was lost, while their track goes on (#1216), or
// the log of the loss leaves out the vendor's code, which is all a deploy has to tell a wrong key from a dropped line;
// #1267: the session opens again only after the wait, not on the next chunk of audio
it("hears a person again after their transcription session was lost, and logs the vendor's code", async () => {
  const { api, media, transcriber, bridge, records, advance } = bridgeWith(
    new FakeSpeechTranscriber().willHear("Back again"),
  );
  api.startCall(CALL, [ATLAS]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(1));

  media.speak(ADA, { pcm: silence(100), sampleRate: RATE });
  await vi.waitFor(() => expect(transcriber.sessions).toHaveLength(1));
  await settle();
  transcriber.lose(0, "SERVER_ERROR");
  media.speak(ADA, { pcm: silence(100), sampleRate: RATE });
  await settle();
  expect(transcriber.sessions).toHaveLength(1);
  advance(1_000);
  media.speak(ADA, { pcm: tone(800), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(1_000), sampleRate: RATE });

  await vi.waitFor(() => expect(api.utterances.map((one) => one.text)).toEqual(["Back again"]));
  expect(transcriber.sessions.map((one) => one.closed)).toEqual([true, false]);
  const lost = records.find((record) => record.msg === "call listening lost");
  expect(lost?.fields).toMatchObject({ errorName: "SpeechTranscriberError", errorCode: "SERVER_ERROR" });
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

// fails if: a person's transcription does not know the names of the call's agents, which it mishears otherwise (#1219)
it("opens each person's transcription with the names of the call's agents", async () => {
  const { api, media, transcriber, bridge } = bridgeWith();
  api.startCall(CALL, [ATLAS, NOVA]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(2));

  media.speak(ADA, { pcm: silence(100), sampleRate: RATE });
  await vi.waitFor(() => expect(transcriber.sessions).toHaveLength(1));
  expect(transcriber.sessions[0]?.vocabulary).toEqual(["Atlas", "Nova"]);
  await bridge.stop();
});

// fails if: a person who pauses after an agent's name ("Atlas, … what did Iris say?") is written as two lines, so the
// agent answers the bare name and the question goes unanswered (#1219, measured on pt-BR speech); or a line with
// more than the name waits for nothing
it("joins a line that is only an agent's name with the same person's next line", async () => {
  const { api, media, bridge } = bridgeWith(
    new FakeSpeechTranscriber().willHear("Atlas,", "o que a Nova acabou de dizer?", "Atlas, e você?"),
  );
  api.startCall(CALL, [ATLAS, NOVA]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(2));

  for (const ms of [500, 900]) {
    media.speak(ADA, { pcm: tone(ms), sampleRate: RATE });
    media.speak(ADA, { pcm: silence(800), sampleRate: RATE });
  }
  await vi.waitFor(() => expect(api.utterances).toHaveLength(1));
  expect(api.utterances[0]).toMatchObject({ speaker: ADA, text: "Atlas, o que a Nova acabou de dizer?" });

  media.speak(ADA, { pcm: tone(700), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(800), sampleRate: RATE });
  await vi.waitFor(() => expect(api.utterances.map((one) => one.text)).toContain("Atlas, e você?"));
  await bridge.stop();
});

// fails if: a person who says only an agent's name and nothing after it is never written
it("writes a line that is only an agent's name when nothing follows it", async () => {
  const { api, media, bridge } = bridgeWith(new FakeSpeechTranscriber().willHear("Nova?"));
  api.startCall(CALL, [ATLAS, NOVA]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(2));

  media.speak(ADA, { pcm: tone(500), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(800), sampleRate: RATE });
  await settle();
  expect(api.utterances).toHaveLength(0);
  await vi.waitFor(() => expect(api.utterances.map((one) => one.text)).toEqual(["Nova?"]), { timeout: 4_000 });
  await bridge.stop();
});

// fails if: the name waits a fixed time and lets go of it while the person is still saying the question: measured on
// pt-BR speech (#1219), the question after "Atlas," ended 3 s after the name, past any short wait
it("keeps an agent's name for as long as the same person goes on speaking after it", async () => {
  const { api, media, bridge } = bridgeWith(
    new FakeSpeechTranscriber().willHear("Atlas,", "o que a Nova acabou de dizer?"),
  );
  api.startCall(CALL, [ATLAS, NOVA]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(2));

  media.speak(ADA, { pcm: tone(500), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(800), sampleRate: RATE });
  // She goes on at once, and her question takes longer than the wait for a name said alone.
  media.speak(ADA, { pcm: tone(1_000), sampleRate: RATE });
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  expect(api.utterances).toHaveLength(0);
  media.speak(ADA, { pcm: silence(800), sampleRate: RATE });

  await vi.waitFor(() => expect(api.utterances).toHaveLength(1));
  expect(api.utterances[0]).toMatchObject({ speaker: ADA, text: "Atlas, o que a Nova acabou de dizer?" });
  await bridge.stop();
});

// fails if: the name is let go while the person's next turn is still being transcribed: the review of #1219 reproduced
// it, the question's turn already ended and committed, its text pending past the wait for a name said alone
it("keeps an agent's name while the same person's next turn is still being transcribed", async () => {
  const transcriber = new FakeSpeechTranscriber().willHear("Atlas,").willHearLater();
  const { api, media, bridge } = bridgeWith(transcriber);
  api.startCall(CALL, [ATLAS, NOVA]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(2));

  media.speak(ADA, { pcm: tone(500), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(800), sampleRate: RATE });
  media.speak(ADA, { pcm: tone(900), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(800), sampleRate: RATE });
  await new Promise((resolve) => setTimeout(resolve, 1_700));
  expect(api.utterances).toHaveLength(0);
  transcriber.release("quanto falta?");

  await vi.waitFor(() => expect(api.utterances).toHaveLength(1));
  expect(api.utterances[0]).toMatchObject({ speaker: ADA, text: "Atlas, quanto falta?" });
  await bridge.stop();
});

// fails if: an earlier turn whose text comes late is taken for what followed the name: the review of #1219 reproduced
// it, an earlier line held the name back and came out after it ("Atlas? Já revisei…")
it("never joins an agent's name with an earlier turn of the same person whose text came late", async () => {
  const transcriber = new FakeSpeechTranscriber().willHearLater().willHear("Atlas?");
  const { api, media, bridge } = bridgeWith(transcriber);
  api.startCall(CALL, [ATLAS, NOVA]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(2));

  media.speak(ADA, { pcm: tone(900), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(800), sampleRate: RATE });
  media.speak(ADA, { pcm: tone(500), sampleRate: RATE });
  media.speak(ADA, { pcm: silence(800), sampleRate: RATE });
  // The name was the last thing she said: it goes alone after the wait, whatever earlier text is still to come.
  await vi.waitFor(() => expect(api.utterances.map((one) => one.text)).toEqual(["Atlas?"]), { timeout: 4_000 });
  transcriber.release("Já revisei a planilha.");

  await vi.waitFor(() => expect(api.utterances).toHaveLength(2));
  expect(api.utterances.map((one) => one.text)).toEqual(["Atlas?", "Já revisei a planilha."]);
  await bridge.stop();
});
