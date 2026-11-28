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
  const listeners = new Map<string, Array<(event: { data?: unknown; code?: number }) => void>>();
  let commits = 0;
  const emit = (type: string, event: { data?: unknown; code?: number } = {}) => {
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
    drop: (code?: number) => emit("close", code === undefined ? {} : { code }),
    /** #1267: the vendor refuses the model with the socket left open. */
    refuseModel: () =>
      message({ type: "error", error: { type: "invalid_request_error", code: "model_not_found", message: "gpt-x" } }),
    refuse: () =>
      message({
        type: "error",
        error: { type: "invalid_request_error", code: "invalid_api_key", message: "Incorrect API key provided: sk-12" },
      }),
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

// fails if: a session whose socket closed still looks open, so the person stays unheard while their track goes on, or a
// turn failed alone is taken for the whole session lost
it("tells a session lost with its socket from a turn that failed", async () => {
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
  expect(session.isOpen()).toBe(true);

  fake.drop();
  expect(session.isOpen()).toBe(false);
  await expect(session.commit()).rejects.toBeInstanceOf(SpeechTranscriberError);
});

// fails if: a session the vendor refuses or drops is lost without saying why, or the vendor's message reaches the error
// (#1219: on a deploy with a wrong key, the log showed only "call listening lost")
it("loses the session with the vendor's error code, or the close code, and never its message", async () => {
  const refused = fakeSocket();
  const transcriber = createOpenAiLiveTranscriber({
    apiKey: "sk-12",
    model: "gpt-live-transcribe",
    languages: ["pt"],
    connect: () => refused.socket,
  });
  const session = await transcriber.open({});
  expect(session.failure()).toBeNull();
  session.append(new Uint8Array(640), 16_000);
  const turn = session.commit();
  await settle();
  refused.refuse();
  refused.drop(3000);

  expect(session.isOpen()).toBe(false);
  expect(session.failure()).toMatchObject({ name: "SpeechTranscriberError", code: "INVALID_API_KEY" });
  expect(session.failure()?.message).not.toMatch(/Incorrect|sk-12/);
  await expect(turn).rejects.toMatchObject({ code: "INVALID_API_KEY" });

  const dropped = fakeSocket();
  const again = await createOpenAiLiveTranscriber({
    apiKey: "sk-12",
    model: "gpt-live-transcribe",
    languages: ["pt"],
    connect: () => dropped.socket,
  }).open({});
  dropped.drop(1006);
  expect(again.failure()).toMatchObject({ code: "SOCKET_CLOSED_1006" });
});

// fails if: a session we closed ourselves reads as lost by the vendor
it("has no failure once we close the session", async () => {
  const fake = fakeSocket();
  const session = await createOpenAiLiveTranscriber({
    apiKey: "sk-12",
    model: "gpt-live-transcribe",
    languages: ["pt"],
    connect: () => fake.socket,
  }).open({});
  session.close();
  fake.drop(1000);
  expect(session.isOpen()).toBe(false);
  expect(session.failure()).toBeNull();
});

// fails if: the names of the call's agents do not reach gpt-live-transcribe as keywords, so a short name opening a
// line is heard as an ordinary word ("Caio" as "Hi", "Bia" as "Ia", #1394) and called_only answers no one; or a name
// the API rejects (`<`, `>`, a line break) is sent and the session update fails for every person; or a call with no
// names sends `keywords`, which the API refuses when the list is empty
it("gives the transcription the call's agent names as keywords, and drops a name the API would reject", async () => {
  const named = fakeSocket();
  await createOpenAiLiveTranscriber({
    apiKey: "sk-test",
    model: "gpt-live-transcribe",
    languages: ["pt"],
    connect: () => named.socket,
  }).open({ vocabulary: ["Caio", "Bia", "A<B>", "C>D", "E\nF"] });

  expect(named.sent[0]?.body).toEqual({
    type: "session.update",
    session: {
      type: "transcription",
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24_000 },
          transcription: {
            model: "gpt-live-transcribe",
            delay: "minimal",
            languages: ["pt"],
            prompt: "Caio, Bia, A<B>, C>D, E\nF",
            keywords: ["Caio", "Bia"],
          },
          turn_detection: null,
        },
      },
    },
  });

  const unnamed = fakeSocket();
  await createOpenAiLiveTranscriber({
    apiKey: "sk-test",
    model: "gpt-live-transcribe",
    languages: ["pt"],
    connect: () => unnamed.socket,
  }).open({});
  expect(JSON.stringify(unnamed.sent[0]?.body)).not.toContain("keywords");
});

// fails if: the names of the call's agents do not reach the transcription as its prompt, so "Atlas" is heard as
// "Atualus" and the call never calls the agent by name (#1219, measured on pt-BR speech); or a session with no names
// sends an empty prompt
it("gives the transcription the call's names as its prompt, and none when there are none", async () => {
  const named = fakeSocket();
  await createOpenAiLiveTranscriber({
    apiKey: "sk-test",
    model: "gpt-live-transcribe",
    languages: ["pt"],
    connect: () => named.socket,
  }).open({ vocabulary: ["Atlas", "Iris"] });
  expect(named.sent[0]?.body).toMatchObject({
    session: { audio: { input: { transcription: { model: "gpt-live-transcribe", prompt: "Atlas, Iris" } } } },
  });

  const unnamed = fakeSocket();
  await createOpenAiLiveTranscriber({
    apiKey: "sk-test",
    model: "gpt-live-transcribe",
    languages: ["pt"],
    connect: () => unnamed.socket,
  }).open({ vocabulary: [] });
  expect(JSON.stringify(unnamed.sent[0]?.body)).not.toContain("prompt");
});

// fails if: a model refused with the socket still open leaves the session open, feeding audio nobody hears (#1267)
it("loses the session when the vendor refuses the model, even with the socket still open", async () => {
  const fake = fakeSocket();
  const session = await createOpenAiLiveTranscriber({
    apiKey: "sk-test",
    model: "gpt-x",
    languages: ["pt"],
    connect: () => fake.socket,
  }).open({});
  fake.refuseModel();

  expect(session.isOpen()).toBe(false);
  expect(session.failure()).toMatchObject({ code: "MODEL_NOT_FOUND" });
  expect(session.failure()?.message).not.toContain("gpt-x");
});

/** #1267: a socket whose handshake fails, as Node's WebSocket shows a refused upgrade: an error, then a close 1006. */
function refusedSocket(): RealtimeSocket {
  const listeners = new Map<string, Array<(event: { data?: unknown; code?: number }) => void>>();
  setTimeout(() => {
    for (const listener of listeners.get("error") ?? []) listener({});
    for (const listener of listeners.get("close") ?? []) listener({ code: 1006 });
  }, 1);
  return {
    send() {
      throw new Error("refusedSocket: never opened");
    },
    close() {
      // Nothing to end.
    },
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
  };
}

// fails if: a key refused at the handshake reads as a dropped line, so the listener keeps trying it (#1267)
it("tells a key refused at the handshake from a dropped line, by asking the API with the same key", async () => {
  const asked: Array<{ url: string; authorization: string | null }> = [];
  const transcriberAnswering = (status: number, body: object) =>
    createOpenAiLiveTranscriber({
      apiKey: "sk-12",
      model: "gpt-live-transcribe",
      languages: ["pt"],
      connect: refusedSocket,
      probe: async (url, init) => {
        asked.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization") });
        return new Response(JSON.stringify(body), { status });
      },
    });

  const refused = transcriberAnswering(401, { error: { code: "invalid_api_key", message: "Incorrect key sk-12" } });
  const error = await refused.open({}).catch((caught: unknown) => caught);
  expect(error).toMatchObject({ name: "SpeechTranscriberError", status: 401, code: "INVALID_API_KEY" });
  expect(String(error)).not.toContain("sk-12");
  expect(asked).toEqual([{ url: "https://api.openai.com/v1/models", authorization: "Bearer sk-12" }]);

  const unnamed = transcriberAnswering(401, { error: { message: "what" } });
  await expect(unnamed.open({})).rejects.toMatchObject({ code: "AUTHENTICATION_ERROR" });

  // A key barred from listing models may still transcribe: a 403 there proves nothing, and the line is tried again.
  const barred = transcriberAnswering(403, { error: { code: "insufficient_permissions", message: "what" } });
  await expect(barred.open({})).rejects.toMatchObject({ code: "SOCKET_ERROR" });

  const dropped = transcriberAnswering(200, { data: [] });
  await expect(dropped.open({})).rejects.toMatchObject({ code: "SOCKET_ERROR" });
});
