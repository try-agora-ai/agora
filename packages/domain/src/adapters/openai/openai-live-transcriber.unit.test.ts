import { expect, it } from "vitest";
import { SpeechTranscriberError } from "../../ports/speech-transcriber.ts";
import { createOpenAiLiveTranscriber } from "./openai-live-transcriber.ts";
import type { RealtimeSocket } from "./realtime-socket.ts";

// #1043 (listening): our translation to OpenAI's realtime transcription (gpt-live-transcribe), against a socket faked
// at the network edge: the session we ask for, the audio we append at the 24 kHz it takes, and each committed turn's
// text matched by its item, whatever order the turns finish in.

type Sent = { type: string; body: unknown; audioBytes?: number };

function readSent(data: string): Sent {
  const body: unknown = JSON.parse(data);
  const type = typeof body === "object" && body !== null && "type" in body ? String(body.type) : "";
  const audio = typeof body === "object" && body !== null && "audio" in body ? String(body.audio) : undefined;
  return { type, body, ...(audio === undefined ? {} : { audioBytes: Buffer.from(audio, "base64").length }) };
}

/** A transcription socket: each commit is answered by `committed`; the test says when each turn's text comes. */
function fakeSocket() {
  const sent: Sent[] = [];
  const listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();
  let commits = 0;
  const emit = (type: string, event: { data?: unknown } = {}) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  const message = (body: object) => emit("message", { data: JSON.stringify(body) });
  const socket: RealtimeSocket = {
    send(data) {
      const parsed = readSent(data);
      sent.push(parsed);
      if (parsed.type !== "input_audio_buffer.commit") return;
      commits += 1;
      const itemId = `item_${commits}`;
      setTimeout(() => message({ type: "input_audio_buffer.committed", item_id: itemId }), 1);
    },
    close() {
      // Nothing to end.
    },
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
  };
  setTimeout(() => emit("open"), 1);
  return {
    socket,
    sent,
    complete: (itemId: string, transcript: string) =>
      message({ type: "conversation.item.input_audio_transcription.completed", item_id: itemId, transcript }),
    /** The provider (or the network) closes the socket. */
    closeFromServer: () => emit("close"),
    fail: (itemId: string) =>
      message({
        type: "conversation.item.input_audio_transcription.failed",
        item_id: itemId,
        error: { message: "what was said" },
      }),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

// fails if: the session is not a transcription with gpt-live-transcribe at 24 kHz and no server turn detection, the
// 16 kHz audio is not resampled, or a turn gets another turn's text
it("asks for a transcription session, appends audio at 24 kHz, and gives each committed turn its own text", async () => {
  const fake = fakeSocket();
  const opened: Array<{ url: string; headers: Record<string, string> }> = [];
  const transcriber = createOpenAiLiveTranscriber({
    apiKey: "sk-test",
    model: "gpt-live-transcribe",
    languages: ["pt"],
    connect: (url, headers) => {
      opened.push({ url, headers });
      return fake.socket;
    },
  });

  const session = await transcriber.open({});
  // 20 ms at 16 kHz: 320 samples, 640 bytes; at 24 kHz, 480 samples, 960 bytes.
  session.append(new Uint8Array(640), 16_000);
  const first = session.commit();
  session.append(new Uint8Array(640), 16_000);
  const second = session.commit();
  await settle();
  fake.complete("item_2", "segunda");
  fake.complete("item_1", "primeira");

  expect(await first).toBe("primeira");
  expect(await second).toBe("segunda");
  expect(opened).toEqual([
    { url: "wss://api.openai.com/v1/realtime?intent=transcription", headers: { authorization: "Bearer sk-test" } },
  ]);
  expect(fake.sent[0]?.body).toEqual({
    type: "session.update",
    session: {
      type: "transcription",
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24_000 },
          transcription: { model: "gpt-live-transcribe", delay: "minimal", languages: ["pt"] },
          turn_detection: null,
        },
      },
    },
  });
  expect(fake.sent.slice(1).map((one) => [one.type, one.audioBytes])).toEqual([
    ["input_audio_buffer.append", 960],
    ["input_audio_buffer.commit", undefined],
    ["input_audio_buffer.append", 960],
    ["input_audio_buffer.commit", undefined],
  ]);
  session.close();
});

// fails if: a failed turn is left waiting forever, or its error carries the vendor's message (it may hold the speech)
it("a turn the transcriber failed rejects with an error that holds no vendor text", async () => {
  const fake = fakeSocket();
  const transcriber = createOpenAiLiveTranscriber({
    apiKey: "sk-test",
    model: "gpt-live-transcribe",
    languages: ["pt"],
    connect: () => fake.socket,
  });
  const session = await transcriber.open({});
  session.append(new Uint8Array(640), 16_000);
  const turn = session.commit();
  await settle();
  fake.fail("item_1");

  await expect(turn).rejects.toBeInstanceOf(SpeechTranscriberError);
  await expect(turn).rejects.not.toThrow(/what was said/);
  session.close();
});

// fails if: a socket the provider closed is not told to the caller (the person would never be heard again), or one we
// closed is (#1043, review)
it("tells the caller once when the provider closes the session, and never when the caller closed it", async () => {
  const fake = fakeSocket();
  const transcriber = createOpenAiLiveTranscriber({
    apiKey: "sk-test",
    model: "gpt-live-transcribe",
    languages: ["pt"],
    connect: () => fake.socket,
  });
  let lost = 0;
  const session = await transcriber.open({ onLost: () => (lost += 1) });

  fake.closeFromServer();
  fake.closeFromServer();

  expect(lost).toBe(1);
  await expect(session.commit()).rejects.toBeInstanceOf(SpeechTranscriberError);

  const other = fakeSocket();
  let otherLost = 0;
  const closing = await createOpenAiLiveTranscriber({
    apiKey: "sk-test",
    model: "gpt-live-transcribe",
    languages: ["pt"],
    connect: () => other.socket,
  }).open({ onLost: () => (otherLost += 1) });
  closing.close();
  other.closeFromServer();
  expect(otherLost).toBe(0);
});
