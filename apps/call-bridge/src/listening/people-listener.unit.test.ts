import { createJsonLogger, type LogRecord } from "@agora/domain/logger";
import { expect, it, vi } from "vitest";
import { FakeSpeechTranscriber } from "../testing/fake-speech-transcriber.ts";
import { type HeardTurn, listenToPeople } from "./people-listener.ts";

// #1267: a person's transcription session lost or refused is opened again after a wait that grows to a ceiling, and
// not at all once the vendor refuses the key or the model; never on every chunk of audio.

const RATE = 24_000;
const ADA = "user_ada";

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
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function listenerWith(transcriber: FakeSpeechTranscriber) {
  const records: LogRecord[] = [];
  const turns: HeardTurn[] = [];
  let now = 1_000_000;
  const listener = listenToPeople(
    {
      transcriber,
      logger: createJsonLogger({ write: () => undefined, forward: (record) => records.push(record) }),
      now: () => now,
    },
    (turn) => turns.push(turn),
  );
  /** A chunk of 20 ms of silence from Ada, then the steps it started. */
  const chunk = async () => {
    listener.hear(ADA, { pcm: silence(20), sampleRate: RATE });
    await settle();
  };
  return {
    listener,
    records,
    turns,
    chunk,
    advance: (ms: number) => {
      now += ms;
    },
    logged: (msg: string) => records.filter((record) => record.msg === msg).map((record) => record.fields),
  };
}

// fails if: the audio that comes while a lost session waits opens another one, or the wait does not grow to its ceiling
it("waits longer after each loss in a row, up to a ceiling, and opens nothing while it waits", async () => {
  const transcriber = new FakeSpeechTranscriber().refuse(8, "SOCKET_CLOSED_1006");
  const { chunk, advance, logged, listener } = listenerWith(transcriber);

  await chunk();
  expect(transcriber.opens).toBe(1);
  const waits: number[] = [];
  for (let i = 0; i < 7; i += 1) {
    const wait = logged("call listening not opened").at(-1)?.retryInMs;
    if (typeof wait !== "number") throw new Error("no wait logged");
    waits.push(wait);
    for (let j = 0; j < 50; j += 1) await chunk();
    advance(wait - 1);
    await chunk();
    expect(transcriber.opens).toBe(i + 1);
    advance(1);
    await chunk();
    expect(transcriber.opens).toBe(i + 2);
  }

  expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  expect(logged("call listening not opened").at(-1)).toMatchObject({
    reason: "SOCKET_CLOSED_1006",
    errorCode: "SOCKET_CLOSED_1006",
    count: 8,
    attempt: 8,
  });
  expect(logged("call listening reopened").at(-1)).toMatchObject({ reason: "SOCKET_CLOSED_1006", count: 7 });
  listener.close();
});

// fails if: a refused key is tried again, for this person or another, or the stop is not in the log with its code
it("stops listening for good once the vendor refuses the key, and logs why", async () => {
  const transcriber = new FakeSpeechTranscriber();
  const { chunk, advance, logged, records, listener } = listenerWith(transcriber);
  await chunk();
  expect(transcriber.sessions).toHaveLength(1);

  transcriber.lose(0, "INVALID_API_KEY");
  for (let i = 0; i < 3; i += 1) {
    await chunk();
    advance(60_000);
  }
  listener.hear("user_bob", { pcm: silence(20), sampleRate: RATE });
  await settle();

  expect(transcriber.opens).toBe(1);
  expect(transcriber.sessions[0]?.closed).toBe(true);
  expect(logged("call listening lost")).toEqual([
    expect.objectContaining({ reason: "INVALID_API_KEY", errorCode: "INVALID_API_KEY", count: 1, retryInMs: null }),
  ]);
  expect(logged("call listening stopped")).toEqual([{ reason: "INVALID_API_KEY", count: 1 }]);
  expect(records.find((record) => record.msg === "call listening stopped")?.level).toBe("error");
  listener.close();
});

// fails if: a dropped line leaves the person unheard, or a turn heard after it does not set the wait back to the first
it("hears a person again after a passing loss, and starts the wait over once a turn is heard", async () => {
  const transcriber = new FakeSpeechTranscriber().willHear("Back again");
  const { listener, chunk, advance, logged, turns } = listenerWith(transcriber);
  await chunk();
  transcriber.lose(0, "SERVER_ERROR");
  await chunk();
  advance(1_000);
  listener.hear(ADA, { pcm: tone(800), sampleRate: RATE });
  listener.hear(ADA, { pcm: silence(1_000), sampleRate: RATE });

  await vi.waitFor(() => expect(turns.map((turn) => turn.text)).toEqual(["Back again"]));
  expect(transcriber.sessions.map((one) => one.closed)).toEqual([true, false]);
  transcriber.lose(1, "SERVER_ERROR");
  await chunk();
  expect(logged("call listening lost").map((one) => one.retryInMs)).toEqual([1_000, 1_000]);
  listener.close();
});
