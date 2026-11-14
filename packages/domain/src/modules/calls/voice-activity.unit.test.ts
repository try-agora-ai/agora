import { expect, it } from "vitest";
import { VoiceActivity, type VoiceEvent } from "./voice-activity.ts";

// #1043 (listening): where a participant's turn starts and ends in their own audio, by energy, at 16 kHz mono PCM16.
// A turn ends after `silenceMs` without speech: that end is when the transcript is committed, instead of waiting
// seconds for Meet's captions.

const RATE = 16_000;

/** `ms` of a 440 Hz tone at `amplitude` (speech stands in), or of near-silence. */
function tone(ms: number, amplitude = 6_000): Uint8Array {
  const samples = Math.round((RATE * ms) / 1000);
  const out = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1)
    out.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / RATE)), i * 2);
  return new Uint8Array(out);
}
const silence = (ms: number) => tone(ms, 40);

/** The events, with the audio they carry in ms and the time they come at. */
function run(chunks: Uint8Array[], chunkBytes?: number) {
  const vad = new VoiceActivity({ sampleRate: RATE, silenceMs: 400 });
  const all = Buffer.concat(chunks);
  const size = chunkBytes ?? 640;
  const events: Array<{ kind: VoiceEvent["kind"]; ms: number; atMs: number }> = [];
  for (let i = 0; i < all.length; i += size) {
    for (const event of vad.push(new Uint8Array(all.subarray(i, i + size)))) {
      events.push({
        kind: event.kind,
        ms: event.kind === "end" ? 0 : Math.round((event.pcm.length / 2 / RATE) * 1000),
        atMs: event.atMs,
      });
    }
  }
  return events;
}

const summary = (events: ReturnType<typeof run>) => events.filter((event) => event.kind !== "audio");

// fails if: a turn is not found, its end comes before 400 ms of silence or much after, or audio is lost before it
it("a turn starts with the speech and the audio just before it, and ends after 400 ms of silence", () => {
  const events = run([silence(500), tone(1_000), silence(800)]);

  // Started 60 ms into the speech (3 frames of 20 ms), with 200 ms of what came before.
  expect(summary(events)).toEqual([
    { kind: "start", ms: 260, atMs: 560 },
    { kind: "end", ms: 0, atMs: 1_900 },
  ]);
  const audio = events.filter((event) => event.kind !== "end").reduce((sum, event) => sum + event.ms, 0);
  // From 200 ms before the speech to the end: 1000 ms of speech and 400 ms of silence after it, and the 200 before.
  expect(audio).toBe(1_600);
});

// fails if: a click or a cough of a few ms starts a turn
it("a sound shorter than 60 ms starts no turn", () => {
  expect(summary(run([silence(300), tone(40), silence(600)]))).toEqual([]);
});

// fails if: a breath between two words ends the turn
it("a pause shorter than the silence that ends a turn keeps it one turn", () => {
  expect(summary(run([silence(300), tone(600), silence(250), tone(600), silence(600)]))).toEqual([
    { kind: "start", ms: 260, atMs: 360 },
    // The second tone's last 10 ms share a 20 ms frame with silence, and still count as speech.
    { kind: "end", ms: 0, atMs: 2_160 },
  ]);
});

// fails if: frames are cut wrong when the chunks are not a whole number of frames
it("chunks of any size find the same turn", () => {
  const chunks = [silence(500), tone(1_000), silence(800)];
  expect(summary(run(chunks, 1_234))).toEqual(summary(run(chunks, 640)));
});

// fails if: a quiet background (a fan, a room) is taken for speech
it("a background below the floor starts no turn", () => {
  expect(summary(run([tone(2_000, 300), silence(500)]))).toEqual([]);
});

// fails if: a turn that never pauses (a monologue, a loud room) is never committed
it("a turn is cut at 15 s, and the speech that goes on is a new turn without repeating audio", () => {
  const events = run([tone(16_000)]);

  expect(summary(events)).toEqual([
    { kind: "start", ms: 60, atMs: 60 },
    { kind: "end", ms: 0, atMs: 15_000 },
    { kind: "start", ms: 60, atMs: 15_060 },
  ]);
});

// fails if: a sample rate that cannot be cut in 20 ms frames of whole samples is taken, and push() spins forever
it.each([0, -16_000, 16_000.5, Number.POSITIVE_INFINITY, Number.NaN, 11_025])("refuses a sample rate of %s", (rate) => {
  expect(() => new VoiceActivity({ sampleRate: rate, silenceMs: 400 })).toThrow(RangeError);
});
