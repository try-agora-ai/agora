import { readFileSync } from "node:fs";
import { fromPublicId, toPublicId } from "@agora/contracts";
import { createJsonLogger, type LogRecord } from "@agora/domain/logger";
import { expect, it, vi } from "vitest";
import { createBridge } from "./bridge.ts";
import { FakeAgoraApi } from "./testing/fake-agora-api.ts";
import { FakeMediaRoom } from "./testing/fake-media-room.ts";
import { FakeSpeechStream } from "./testing/fake-speech-stream.ts";
import { FakeSpeechTranscriber } from "./testing/fake-speech-transcriber.ts";

// #1216 (ADR-0140): a recorded conversation of two people, each on their own track, as the media server delivers it:
// Ada speaks, Bob answers, Ada goes on. Our VAD finds the turns in the real speech, and each turn is written as the
// person whose track it came from. The voices are two different speakers of flite, 16-bit mono PCM at 8 kHz:
//   ffmpeg -f lavfi -i "flite=text='Good morning. Can everyone hear me?':voice=slt" -f s16le -ac 1 -ar 8000 ada-1.pcm
//   ffmpeg -f lavfi -i "flite=text='Great, then let us start with the budget.':voice=slt" -f s16le -ac 1 -ar 8000 ada-2.pcm
//   ffmpeg -f lavfi -i "flite=text='Yes, I can hear you fine.':voice=kal" -f s16le -ac 1 -ar 8000 bob-1.pcm

const RATE = 8_000;
const FRAME_BYTES = (RATE / 1000) * 20 * 2;
const CALL = toPublicId("call", "019a0000-0000-7000-8000-0000000000ca");
const ADA = toPublicId("user", "019a0000-0000-7000-8000-0000000000ad");
const BOB = toPublicId("user", "019a0000-0000-7000-8000-0000000000bb");
const ATLAS = { agentId: toPublicId("agent", "019a0000-0000-7000-8000-0000000000a7"), name: "Atlas" };

const recorded = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./testing/recorded/${name}.pcm`, import.meta.url)));
const silence = (ms: number) => new Uint8Array((RATE / 1000) * ms * 2);

/** A track: what it says, in order, as one stream of PCM. */
const track = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

// fails if: a turn is written under the other person, two turns of one person merge, or a sentence splits in two
it("writes each turn of a recorded conversation as the person who said it", async () => {
  const api = new FakeAgoraApi();
  const media = new FakeMediaRoom();
  const transcriber = new FakeSpeechTranscriber().willHear("first", "second", "third");
  const bridge = createBridge({
    api,
    media,
    transcriber,
    speech: new FakeSpeechStream(),
    logger: createJsonLogger({ write: () => undefined }),
    now: Date.now,
  });
  api.startCall(CALL, [ATLAS]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(1));

  const ada1 = recorded("ada-1");
  const bob1 = recorded("bob-1");
  const ada2 = recorded("ada-2");
  // Ada: 0.3 s in, her first sentence; her second 1 s after Bob's answer ends. Bob answers 0.8 s after her.
  const msOf = (pcm: Uint8Array) => (pcm.length / 2 / RATE) * 1000;
  const bobStarts = 300 + msOf(ada1) + 800;
  const adaAgain = bobStarts + msOf(bob1) + 1_000;
  const tracks = new Map([
    [ADA, track(silence(300), ada1, silence(adaAgain - 300 - msOf(ada1)), ada2, silence(1_500))],
    [BOB, track(silence(bobStarts), bob1, silence(adaAgain + msOf(ada2) + 1_500 - bobStarts - msOf(bob1)))],
  ]);
  // Both tracks at once, 20 ms at a time, as two microphones are heard.
  const length = Math.max(...[...tracks.values()].map((pcm) => pcm.length));
  for (let at = 0; at < length; at += FRAME_BYTES) {
    for (const [identity, pcm] of tracks) {
      const frame = pcm.subarray(at, at + FRAME_BYTES);
      if (frame.length > 0) media.speak(identity, { pcm: frame, sampleRate: RATE });
    }
    // A frame at a time: the transcriber's sessions open while the audio keeps coming, as it does live.
    if (at % (FRAME_BYTES * 25) === 0) await new Promise<void>((resolve) => setImmediate(resolve));
  }

  await vi.waitFor(() => expect(api.utterances).toHaveLength(3));
  expect(api.utterances.map(({ speaker, text }) => ({ speaker, text }))).toEqual([
    { speaker: ADA, text: "first" },
    { speaker: BOB, text: "second" },
    { speaker: ADA, text: "third" },
  ]);
  // Each turn lasts its sentence, with the onset before it and the silence that ended it: never the whole track.
  const [first, second, third] = api.utterances.map((one) => one.durationMs);
  expect(first).toBeGreaterThan(2_000);
  expect(first).toBeLessThan(3_500);
  expect(second).toBeGreaterThan(2_000);
  expect(second).toBeLessThan(3_500);
  expect(third).toBeGreaterThan(2_200);
  expect(third).toBeLessThan(3_700);
  // One session per person: Ada's took her two turns.
  expect(transcriber.sessions.map((one) => one.commits)).toEqual([2, 1]);
  await bridge.stop();
});

// #1255 (ADR-0144): the same conversation in an external meeting: one track, `meeting_<call>`, of everyone, and the
// gateway telling on `agora.meeting` who speaks there, by its own clock (12 s behind the bridge's here). Ada's second
// sentence came with no speaking indicator, so its turn has no name.
// fails if: a turn of the meeting is named after someone who was not speaking then, the gateway's clock is taken for
// the bridge's, a turn no one was seen speaking in gets a name, or the counts by call are not logged
it("names each turn of a recorded meeting after who was speaking there, and none on a doubt", async () => {
  const api = new FakeAgoraApi();
  const media = new FakeMediaRoom();
  const transcriber = new FakeSpeechTranscriber().willHear("first", "second", "third");
  const records: LogRecord[] = [];
  let now = 1_800_000_000_000;
  const bridge = createBridge({
    api,
    media,
    transcriber,
    speech: new FakeSpeechStream(),
    logger: createJsonLogger({ write: () => undefined, forward: (record) => records.push(record) }),
    now: () => now,
  });
  api.startCall(CALL, [ATLAS]);
  await bridge.reconcile();
  await vi.waitFor(() => expect(media.present()).toHaveLength(1));

  const ada1 = recorded("ada-1");
  const bob1 = recorded("bob-1");
  const ada2 = recorded("ada-2");
  const msOf = (pcm: Uint8Array) => (pcm.length / 2 / RATE) * 1000;
  const bobStarts = 300 + msOf(ada1) + 800;
  const adaAgain = bobStarts + msOf(bob1) + 1_000;
  const meeting = track(silence(adaAgain), ada2, silence(1_500));
  meeting.set(ada1, (RATE / 1000) * 300 * 2);
  meeting.set(bob1, (RATE / 1000) * bobStarts * 2);
  const GATEWAY = `meeting_${fromPublicId("call", CALL)}`;
  const gatewayClock = now - 12_000;
  // What the gateway tells, by the meeting's audio time; the meeting's indicator lags the voice by ~200 ms.
  const told = [
    { atMs: 0, message: { type: "participants", names: ["Ada", "Bob"] } },
    { atMs: 500, message: { type: "speaking", name: "Ada", speaking: true } },
    { atMs: 300 + msOf(ada1) + 200, message: { type: "speaking", name: "Ada", speaking: false } },
    { atMs: bobStarts + 200, message: { type: "speaking", name: "Bob", speaking: true } },
    { atMs: bobStarts + msOf(bob1) + 200, message: { type: "speaking", name: "Bob", speaking: false } },
  ];
  for (let at = 0; at < meeting.length; at += FRAME_BYTES) {
    const atMs = (at / FRAME_BYTES) * 20;
    while (told[0] !== undefined && told[0].atMs <= atMs) {
      const next = told.shift();
      if (next !== undefined) media.send(GATEWAY, "agora.meeting", { ...next.message, at: gatewayClock + next.atMs });
    }
    media.speak(GATEWAY, { pcm: meeting.subarray(at, at + FRAME_BYTES), sampleRate: RATE });
    now += 20;
    if (at % (FRAME_BYTES * 25) === 0) await new Promise<void>((resolve) => setImmediate(resolve));
  }

  await vi.waitFor(() => expect(api.utterances).toHaveLength(3));
  expect(api.utterances.map(({ speaker, text }) => ({ speaker, text }))).toEqual([
    { speaker: { name: "Ada" }, text: "first" },
    { speaker: { name: "Bob" }, text: "second" },
    { speaker: { name: null }, text: "third" },
  ]);
  await bridge.stop();
  const ended = records.find((record) => record.msg === "call session ended");
  expect(ended?.fields).toMatchObject({ named: 2, unnamed: 1 });
  // ADR-0014: neither what was said nor a name shown in the meeting reaches a log.
  expect(JSON.stringify(records)).not.toMatch(/first|second|third|Ada|Bob/);
});
