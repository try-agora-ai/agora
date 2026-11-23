import { expect, it } from "vitest";
import type { SpeechChunk } from "../../ports/speech-stream.ts";
import { VoiceSessionError } from "../../ports/voice-session.ts";
import { createOpenAiLiveVoice } from "./openai-live-voice.ts";
import type { RealtimeSocket } from "./realtime-socket.ts";

// #1218 (ADR-0139): our translation to OpenAI's GPT-Live, against a socket faked at the network edge: the session we
// start, the audio we send, the delegations we read, and how we answer or turn one down.

type Body = Record<string, unknown> & { type: string };

function bodyOf(data: string): Body {
  const value: unknown = JSON.parse(data);
  if (typeof value !== "object" || value === null || !("type" in value) || typeof value.type !== "string") {
    throw new Error("not an event");
  }
  return { ...value, type: value.type };
}

function fakeSocket(options: { refuseStart?: boolean } = {}) {
  const sent: Body[] = [];
  const listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();
  let closed = false;
  const emit = (type: string, event: { data?: unknown } = {}) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  const message = (body: object) => emit("message", { data: JSON.stringify(body) });
  const socket: RealtimeSocket = {
    send(data) {
      const body = bodyOf(data);
      sent.push(body);
      if (body.type !== "session.start") return;
      setTimeout(() => {
        if (options.refuseStart)
          message({ type: "error", error: { code: "model_not_found", message: "said: secret words" } });
        else message({ type: "session.started", session: { id: "sess_1" } });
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
  return { socket, sent, message, emit, closed: () => closed };
}

function recorder() {
  const audio: SpeechChunk[] = [];
  const delegations: string[] = [];
  const losses: VoiceSessionError[] = [];
  let lost = 0;
  return {
    audio,
    delegations,
    lost: () => lost,
    losses,
    events: {
      audio: (chunk: SpeechChunk) => audio.push(chunk),
      delegated: (id: string) => delegations.push(id),
      lost: (error: VoiceSessionError) => {
        lost += 1;
        losses.push(error);
      },
    },
  };
}

// fails if: the session is not started with client delegation, PCM at 24 kHz, the agent's voice and name, or the
// people's audio, delegations and the model's voice are not translated both ways
it("starts a session of the agent with client delegation and translates audio and delegations both ways", async () => {
  const fake = fakeSocket();
  const seen = recorder();
  const opened: Array<{ url: string; headers: Record<string, string> }> = [];
  const voice = createOpenAiLiveVoice({
    apiKey: "sk-test",
    model: "gpt-live-1",
    voices: ["marin"],
    acknowledgementDelayMs: 800,
    connect: (url, headers) => {
      opened.push({ url, headers });
      return fake.socket;
    },
  });

  const session = await voice.open({ agentName: "Atlas", voice: "marin", events: seen.events });

  expect(opened).toEqual([
    { url: "wss://api.openai.com/v1/live/sessions", headers: { authorization: "Bearer sk-test" } },
  ]);
  expect(fake.sent[0]).toMatchObject({
    type: "session.start",
    session: {
      model: "gpt-live-1",
      audio: { format: { type: "audio/pcm", rate: 24_000 }, output: { voice: "marin" } },
      delegation: { type: "client", acknowledgement_delay_ms: 800 },
    },
  });
  expect(JSON.stringify(fake.sent[0])).toContain("You are Atlas");
  // No tools and no history of the Room: the work is the Run's.
  expect(fake.sent[0]?.session).not.toHaveProperty("tools");

  session.hear(new Uint8Array([1, 2, 3, 4]), 24_000);
  expect(fake.sent.at(-1)).toEqual({ type: "session.input_audio.append", audio: "AQIDBA==" });

  fake.message({ type: "session.delegation.created", delegation: { id: "del_1" } });
  fake.message({ type: "session.output_audio.delta", delta: Buffer.from([9, 8]).toString("base64") });
  expect(seen.delegations).toEqual(["del_1"]);
  expect(seen.audio).toEqual([{ pcm: new Uint8Array([9, 8]), sampleRate: 24_000 }]);

  session.answer("del_1", "The launch is on December 2.");
  session.refuse("del_2");
  expect(fake.sent.slice(-2)).toEqual([
    { type: "session.commentary.append", delegation_id: "del_1", content: "The launch is on December 2." },
    expect.objectContaining({ type: "session.thinking.append", delegation_id: "del_2" }),
  ]);

  session.close();
  expect(fake.sent.at(-1)).toEqual({ type: "session.close" });
  expect(fake.closed()).toBe(true);
  // Closed by us is not lost.
  fake.emit("close");
  expect(seen.lost()).toBe(0);
});

// fails if: an agent's model is told to delegate only the team's work, so it answers a general question or a request
// for an idea by itself and the bridge, which mutes its own answers, falls back to the pipeline (#1266); or the two
// agents of a call are told different rules
it("tells every agent's model to delegate whatever is asked of it, even a simple question, and never to answer alone", async () => {
  const instructions: Record<string, string> = {};
  for (const agentName of ["Atlas", "Iris"]) {
    const fake = fakeSocket();
    const voice = createOpenAiLiveVoice({
      apiKey: "sk-test",
      model: "gpt-live-1",
      voices: ["marin"],
      connect: () => fake.socket,
    });
    await voice.open({ agentName, voice: "marin", events: recorder().events });
    const session = fake.sent[0]?.session;
    if (typeof session !== "object" || session === null || !("instructions" in session)) throw new Error("no session");
    instructions[agentName] = String(session.instructions);
  }

  const atlas = instructions.Atlas ?? "";
  expect(atlas).toContain("Generate <|SpawnThinking|> every time someone talking to you (Atlas) asks");
  expect(atlas).toContain("even one about the world or one whose answer seems simple");
  expect(atlas).toContain("Never answer on your own");
  expect(atlas).not.toContain("anything about the\nteam's work");
  expect(instructions.Iris).toBe(atlas.replaceAll("Atlas", "Iris"));
});

// fails if: a session the vendor refuses is taken as open, or its reason (which may echo speech) reaches the error
it("rejects with a voice session error, without the vendor's words, when the session does not start", async () => {
  const fake = fakeSocket({ refuseStart: true });
  const voice = createOpenAiLiveVoice({
    apiKey: "k",
    model: "gpt-live-1",
    voices: ["marin"],
    connect: () => fake.socket,
  });

  const opening = voice.open({ agentName: "Atlas", voice: "marin", events: recorder().events });

  await expect(opening).rejects.toBeInstanceOf(VoiceSessionError);
  await expect(opening).rejects.not.toThrow(/secret/);
  // #1219: the vendor's code, for the log of the fallback to the pipeline's voice.
  await expect(opening).rejects.toMatchObject({ code: "MODEL_NOT_FOUND" });
  expect(fake.closed()).toBe(true);
});

// fails if: a session whose connection drops is not told to the bridge, so the agent would keep a dead voice
it("tells the bridge once when the session is lost", async () => {
  const fake = fakeSocket();
  const seen = recorder();
  const voice = createOpenAiLiveVoice({
    apiKey: "k",
    model: "gpt-live-1",
    voices: ["marin"],
    connect: () => fake.socket,
  });
  await voice.open({ agentName: "Atlas", voice: "marin", events: seen.events });

  fake.emit("close");
  fake.emit("error");
  expect(seen.lost()).toBe(1);
});

// fails if: a session the vendor ends is told to the bridge without why (#1219: live, most sessions were lost and the
// log could not say whether the vendor closed them, refused a message or dropped the line)
it("tells the bridge why the session was lost, by the vendor's code", async () => {
  const fake = fakeSocket();
  const seen = recorder();
  const voice = createOpenAiLiveVoice({
    apiKey: "k",
    model: "gpt-live-1",
    voices: ["marin"],
    connect: () => fake.socket,
  });
  await voice.open({ agentName: "Atlas", voice: "marin", events: seen.events });
  fake.message({ type: "error", error: { code: "session_expired", message: "said: secret words" } });
  expect(seen.losses.map((error) => error.code)).toEqual(["SESSION_EXPIRED"]);

  const closing = fakeSocket();
  const again = recorder();
  await createOpenAiLiveVoice({
    apiKey: "k",
    model: "gpt-live-1",
    voices: ["marin"],
    connect: () => closing.socket,
  }).open({ agentName: "Atlas", voice: "marin", events: again.events });
  closing.message({ type: "session.closed" });
  expect(again.losses.map((error) => error.code)).toEqual(["SESSION_CLOSED"]);
});
