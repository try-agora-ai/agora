import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { Clock } from "../../platform/clock.ts";
import type { MeetingBot } from "../../ports/meeting-bot.ts";
import { fakeCallServices } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeSpeechTranscriber } from "../../testing/fakes/speech-transcriber.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listEvents } from "../rooms/index.ts";
import { followCallAudio } from "./call-audio.ts";
import { listCallAgents } from "./calls.repo.ts";
import { receiveMeetingBotEvent } from "./receive-bot-event.ts";
import { startCall } from "./start-call.ts";

// #1043 (listening): with CALL_TRANSCRIPTION=audio, the call is heard from each participant's own audio on the bot's
// socket: a turn ends after a short silence (our VAD), is transcribed, and is written as a line of the call by the
// participant's name, without waiting for Meet's captions. Captions are dropped while that audio is heard.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const RATE = 16_000;
const AUDIO = { url: "ws://api.test/internal/meeting-bot/audio", secret: "c2VjcmV0LW9mLXRoZS10ZXN0" };

function tone(ms: number, amplitude = 6_000): Buffer {
  const samples = Math.round((RATE * ms) / 1000);
  const out = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1)
    out.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / RATE)), i * 2);
  return out;
}

/** A meeting bot whose socket messages are `{ ref, pcm, at }`, and that joins with what it was asked. */
function listeningBot() {
  const joins: Array<{ audioUrl?: string; participantAudio?: boolean }> = [];
  const bot: MeetingBot = {
    ...fakeCallServices().meetingBot,
    async join(input) {
      joins.push({
        ...(input.audioUrl === undefined ? {} : { audioUrl: input.audioUrl }),
        ...(input.participantAudio === undefined ? {} : { participantAudio: input.participantAudio }),
      });
      return { botRef: `bot_${joins.length}` };
    },
    audioMessage: () => "frame",
    readAudioMessage(raw) {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || !("ref" in parsed) || !("pcm" in parsed)) return null;
      return {
        participantRef: String(parsed.ref),
        pcm: new Uint8Array(Buffer.from(String(parsed.pcm), "base64")),
        sampleRate: RATE,
        at: "at" in parsed ? Number(parsed.at) : 0,
      };
    },
  };
  return { bot, joins };
}

/** A clock the test moves forward, for the waits before a lost session is opened again. */
function movingClock(): Clock & { advance: (ms: number) => void } {
  let now = Date.parse("2026-01-01T10:00:00.000Z");
  return { now: () => new Date(now), advance: (ms) => (now += ms) };
}

async function listeningCall(transcriber: FakeSpeechTranscriber, clock = movingClock()) {
  const { bot, joins } = listeningBot();
  const deps = makeTestDeps({
    clock,
    calls: { ...fakeCallServices(), meetingBot: bot, audioSocket: AUDIO, transcriber },
  });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const started = await startCall(deps, owner, {
    roomId,
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    agentIds: [agentId],
    eventId: randomUUID(),
  });
  if (!started.ok) throw new Error(started.error.code);
  const [agent] = await listCallAgents(deps.db, owner, started.value.callId);
  if (!agent?.botRef) throw new Error("no bot");
  const botRef = agent.botRef;
  await receiveMeetingBotEvent(deps, { kind: "state", botRef, state: "in_call" });
  const token = joins[0]?.audioUrl?.slice(`${AUDIO.url}/`.length) ?? "";
  const lines: number[] = [];
  const follow = await followCallAudio(deps, token, () => undefined, { onLine: (line) => lines.push(line.seq) });
  if (follow === null) throw new Error("the socket was refused");
  /** `ref` says `audio` on the socket, in chunks of 20 ms, as Attendee sends it; the meeting's time goes on. */
  let meetingMs = 1_000;
  const say = (ref: string, audio: Buffer) => {
    for (let i = 0; i < audio.length; i += 640) {
      follow.hear(JSON.stringify({ ref, pcm: audio.subarray(i, i + 640).toString("base64"), at: meetingMs }));
      meetingMs += 20;
    }
  };
  const present = (ref: string, name: string) =>
    receiveMeetingBotEvent(deps, { kind: "presence", botRef, present: true, participant: { name, ref } });
  const utterances = async () =>
    (await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 })).flatMap((event) =>
      event.type === "call.utterance" ? [{ speaker: event.payload.speaker.name, text: event.payload.text }] : [],
    );
  const caption = (key: string) =>
    receiveMeetingBotEvent(deps, {
      kind: "utterance",
      botRef,
      key,
      speaker: { name: "Ada", ref: "spaces/x/devices/7" },
      text: `caption ${key}`,
      startedAt: 1,
      durationMs: 1_000,
    });
  return { deps, botRef, joins, follow, say, present, utterances, lines, caption };
}

const turn = () => Buffer.concat([tone(300, 40), tone(900), tone(600, 40)]);

// fails if: a participant's turn is not written once their silence ends it, by their name, or not told to the call
it("a participant's turn heard on the bot's socket becomes a line of the call by their name", async () => {
  const transcriber = new FakeSpeechTranscriber().willHear("Atlas, qual é o prazo?");
  const call = await listeningCall(transcriber);
  expect(call.joins[0]?.participantAudio).toBe(true);
  await call.present("spaces/x/devices/7", "Ada");

  call.say("spaces/x/devices/7", turn());

  await expect.poll(() => call.lines.length).toBe(1);
  expect(await call.utterances()).toEqual([{ speaker: "Ada", text: "Atlas, qual é o prazo?" }]);
  expect(transcriber.sessions.map((one) => one.commits)).toEqual([1]);
  await call.follow.stop();
  expect(transcriber.sessions.map((one) => one.closed)).toEqual([true]);
});

// fails if: Meet's caption of the same speech is written too, or the captions are lost when the audio stops coming
it("captions are dropped while the call is heard from its audio, and written again once its socket closed", async () => {
  const call = await listeningCall(new FakeSpeechTranscriber());
  const caption = (key: string) =>
    receiveMeetingBotEvent(call.deps, {
      kind: "utterance",
      botRef: call.botRef,
      key,
      speaker: { name: "Ada", ref: "spaces/x/devices/7" },
      text: `caption ${key}`,
      startedAt: 1,
      durationMs: 1_000,
    });

  expect(await caption("c1")).toBeNull();
  await call.follow.stop();
  expect(await caption("c2")).not.toBeNull();
  expect(await call.utterances()).toEqual([{ speaker: "Ada", text: "caption c2" }]);
});

// fails if: another agent's voice in the meeting is transcribed (it costs, and it would answer itself)
it("an agent's own voice in the meeting is not transcribed", async () => {
  const transcriber = new FakeSpeechTranscriber();
  const call = await listeningCall(transcriber);
  await call.present("spaces/x/devices/9", "Atlas");

  call.say("spaces/x/devices/9", turn());
  await new Promise((resolve) => setTimeout(resolve, 100));

  expect(transcriber.sessions).toEqual([]);
  expect(await call.utterances()).toEqual([]);
});

// fails if: a noise or a turn with no words becomes an empty line
it("a turn transcribed as nothing writes nothing", async () => {
  const transcriber = new FakeSpeechTranscriber().willHear("");
  const call = await listeningCall(transcriber);
  await call.present("spaces/x/devices/7", "Ada");

  call.say("spaces/x/devices/7", turn());
  await expect.poll(() => transcriber.sessions[0]?.commits ?? 0).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(await call.utterances()).toEqual([]);
  expect(call.lines).toEqual([]);
});

// fails if: a session the provider dropped is used for good (the person is never heard again), or the captions stay
// dropped while nothing transcribes (#1043, review)
it("a lost transcription lets the captions through, and the person's next turn opens a new session after a wait", async () => {
  const clock = movingClock();
  const transcriber = new FakeSpeechTranscriber().willHear("primeira", "segunda");
  const call = await listeningCall(transcriber, clock);
  await call.present("spaces/x/devices/7", "Ada");
  call.say("spaces/x/devices/7", turn());
  await expect.poll(() => call.lines.length).toBe(1);

  transcriber.sessions[0]?.lose();

  // Nothing transcribes now: Meet's caption is the transcript again.
  expect(await call.caption("while-down")).not.toBeNull();
  // Within the wait, the person's speech opens no session.
  call.say("spaces/x/devices/7", turn());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(transcriber.sessions.length).toBe(1);
  // After it, the next turn opens one and is heard; the captions are dropped again.
  clock.advance(1_000);
  call.say("spaces/x/devices/7", turn());
  // `lines` counts what the listener told the workflow; the caption was written by the webhook's path.
  await expect.poll(() => call.lines.length).toBe(2);
  expect(transcriber.sessions.length).toBe(2);
  expect(await call.caption("after")).toBeNull();
  expect(await call.utterances()).toEqual([
    { speaker: "Ada", text: "primeira" },
    { speaker: "Ada", text: "caption while-down" },
    { speaker: "Ada", text: "segunda" },
  ]);
});
