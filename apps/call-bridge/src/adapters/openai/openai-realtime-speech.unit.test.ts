import { expect, it } from "vitest";
import { SpeechStreamError } from "../../ports/speech-stream.ts";
import { createOpenAiRealtimeSpeech } from "./openai-realtime-speech.ts";
import type { RealtimeSocket } from "./realtime-socket.ts";

// #1043 (voice latency), #1217: our translation to OpenAI's Realtime API, text in and audio out, against a socket faked at the
// network edge: what we send for each sentence, and the PCM we take from its audio deltas.

type Sent = { type: string; sentence?: string; body: unknown };

/** What the adapter sent: its type, the sentence of a response, and the whole body for the assertions. */
function readSent(data: string): Sent {
  const body: unknown = JSON.parse(data);
  const type = typeof body === "object" && body !== null && "type" in body ? String(body.type) : "";
  const text = JSON.stringify(body).match(/"input_text","text":"([^"]*)"/)?.[1];
  return { type, body, ...(text === undefined ? {} : { sentence: text }) };
}

/** A Realtime socket that answers each `response.create` with the scripted audio deltas, then `response.done`. */
function fakeSocket(script: { deltas: (sentence: string) => string[]; fail?: boolean }) {
  const sent: Sent[] = [];
  const listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();
  let closed = false;
  const emit = (type: string, event: { data?: unknown } = {}) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  const message = (body: object) => emit("message", { data: JSON.stringify(body) });
  const socket: RealtimeSocket = {
    send(data) {
      const parsed = readSent(data);
      sent.push(parsed);
      if (parsed.type !== "response.create") return;
      const sentence = parsed.sentence ?? "";
      setTimeout(() => {
        if (script.fail) {
          message({
            type: "error",
            error: { type: "invalid_request_error", code: "insufficient_quota", message: "quota" },
          });
          return;
        }
        for (const delta of script.deltas(sentence)) message({ type: "response.output_audio.delta", delta });
        message({ type: "response.done", response: { status: "completed" } });
      }, 1);
    },
    close() {
      closed = true;
    },
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
  };
  setTimeout(() => emit("open"), 1);
  return { socket, sent, closed: () => closed };
}

const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");

// fails if: a sentence is not sent as its own out-of-band response, the session is not set to PCM audio with the voice,
// the PCM is not the deltas decoded in order, or the socket is left open
it("each sentence becomes an audio response, and its deltas come out as PCM in order", async () => {
  const fake = fakeSocket({ deltas: (sentence) => (sentence === "One." ? [b64([1, 2]), b64([3, 4])] : [b64([5, 6])]) });
  const opened: Array<{ url: string; headers: Record<string, string> }> = [];
  const speech = createOpenAiRealtimeSpeech({
    apiKey: "sk-test",
    model: "gpt-realtime-2.1-mini",
    voices: ["marin", "cedar"],
    connect: (url, headers) => {
      opened.push({ url, headers });
      return fake.socket;
    },
  });

  const session = await speech.open({ voice: "marin" });
  const chunks: Array<{ pcm: number[]; sampleRate: number }> = [];
  for await (const chunk of session.say(["One.", "Two."], {})) {
    chunks.push({ pcm: [...chunk.pcm], sampleRate: chunk.sampleRate });
  }
  session.close();

  expect(speech.model).toBe("gpt-realtime-2.1-mini");
  expect(opened).toEqual([
    {
      url: "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini",
      headers: { authorization: "Bearer sk-test" },
    },
  ]);
  expect(chunks).toEqual([
    { pcm: [1, 2], sampleRate: 24_000 },
    { pcm: [3, 4], sampleRate: 24_000 },
    { pcm: [5, 6], sampleRate: 24_000 },
  ]);
  expect(fake.sent.map((one) => one.type)).toEqual(["session.update", "response.create", "response.create"]);
  expect(fake.sent[0]?.body).toMatchObject({
    session: {
      type: "realtime",
      output_modalities: ["audio"],
      audio: { output: { format: { type: "audio/pcm", rate: 24_000 }, voice: "marin" } },
    },
  });
  expect(fake.sent[1]?.body).toMatchObject({
    response: {
      conversation: "none",
      output_modalities: ["audio"],
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "One." }] }],
    },
  });
  expect(fake.closed()).toBe(true);
});

// fails if: an error of the voice is swallowed (the call would wait in silence), carries the vendor's message, or
// leaves out the vendor's code, which the log needs to tell a spent quota from a dropped line (#1219)
it("an error event of the voice rejects with a speech error that holds the vendor's code and no vendor text", async () => {
  const fake = fakeSocket({ deltas: () => [], fail: true });
  const speech = createOpenAiRealtimeSpeech({
    apiKey: "sk-test",
    model: "gpt-realtime-2.1-mini",
    voices: ["marin", "cedar"],
    connect: () => fake.socket,
  });
  const session = await speech.open({ voice: "marin" });

  const said = (async () => {
    for await (const _chunk of session.say(["One."], {})) {
      // nothing comes
    }
  })();

  await expect(said).rejects.toBeInstanceOf(SpeechStreamError);
  await expect(said).rejects.not.toThrow(/quota/);
  await expect(said).rejects.toMatchObject({ code: "INSUFFICIENT_QUOTA" });
  session.close();
});
