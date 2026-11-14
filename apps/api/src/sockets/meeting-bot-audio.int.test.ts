import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import {
  callAudioChannel,
  createAttendeeMeetingBot,
  type Deps,
  receiveMeetingBotEvent,
  startCall,
} from "@agora/domain";
import { FakeSpeechTranscriber, fakeCallServices, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import { afterEach, expect, it } from "vitest";
import { createBotAudioHost } from "./meeting-bot-audio.ts";

// #1043 (voice latency): the meeting bot's realtime audio socket, served by the API. A bot opens it with the token of
// its call agent; every frame of the agent's voice published in Valkey goes down that socket in the vendor's format.
// Against a real client, Node's own WebSocket.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const AUDIO_PATH = "/internal/meeting-bot/audio";

type MeetingBot = NonNullable<Deps["calls"]>["meetingBot"];

const opened: Array<{ server: Server; close: () => void }> = [];
afterEach(async () => {
  for (const one of opened.splice(0)) {
    one.close();
    await new Promise((resolve) => one.server.close(resolve));
  }
});

// Attendee's own reading of its socket's messages, so the test speaks its format.
const attendee = createAttendeeMeetingBot({ baseUrl: "http://attendee.test", apiKey: "k", webhookSecret: "c2VjcmV0" });

async function botWithSocket(transcriber?: FakeSpeechTranscriber) {
  const audioUrls: string[] = [];
  const told: number[] = [];
  const base = fakeCallServices().meetingBot;
  const meetingBot: MeetingBot = {
    ...base,
    async join(input) {
      if (input.audioUrl !== undefined) audioUrls.push(input.audioUrl);
      return { botRef: `bot_${audioUrls.length}` };
    },
    audioMessage: ({ pcm, sampleRate }) => JSON.stringify({ bytes: [...pcm], sampleRate }),
    ...(attendee.readAudioMessage && { readAudioMessage: attendee.readAudioMessage }),
  };
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const baseUrl = `ws://127.0.0.1:${address.port}${AUDIO_PATH}`;
  const deps = makeTestDeps({
    calls: {
      ...fakeCallServices(),
      meetingBot,
      audioSocket: { url: baseUrl, secret: "c2VjcmV0LW9mLXRoZS10ZXN0" },
      sessions: {
        watch: async () => undefined,
        tellLine: async ({ seq }: { seq: number }) => {
          told.push(seq);
        },
        tellEnded: async () => undefined,
      },
      ...(transcriber === undefined ? {} : { transcriber }),
    },
  });
  const host = createBotAudioHost(deps);
  host.attach(server);
  opened.push({ server, close: () => host.close() });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const started = await startCall(deps, owner, {
    roomId,
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    agentIds: [agentId],
    eventId: randomUUID(),
  });
  if (!started.ok) throw new Error(started.error.code);
  const [audioUrl] = audioUrls;
  if (audioUrl === undefined) throw new Error("no audio socket given to the bot");
  const callAgentId = audioUrl.slice(`${baseUrl}/`.length).split(".")[1] ?? "";
  return { deps, audioUrl, baseUrl, callAgentId, told };
}

// fails if: a frame of the agent's voice does not reach the bot's socket, in the vendor's format and in order
it("a bot's socket opened with its token receives its call agent's voice frames, in order", async () => {
  const { deps, audioUrl, callAgentId } = await botWithSocket();
  const socket = new WebSocket(audioUrl);
  const received: unknown[] = [];
  socket.addEventListener("message", (event) => received.push(JSON.parse(String(event.data))));
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  // The socket counts as open once the API marked it: a frame published now is heard.
  await expect.poll(() => deps.logger.lines.some((line) => line.msg === "call audio socket opened")).toBe(true);
  // The meeting's own audio may come up the socket; it is not echoed back.
  socket.send(JSON.stringify({ trigger: "realtime_audio.mixed", data: { chunk: "AAAA", sample_rate: 16_000 } }));

  for (const [n, bytes] of [
    [1, 2],
    [3, 4],
  ].entries()) {
    await deps.redis.publish(
      callAudioChannel(callAgentId),
      JSON.stringify({ runId: randomUUID(), n, pcm: Buffer.from(bytes).toString("base64"), sampleRate: 24_000 }),
    );
  }

  await expect.poll(() => received.length).toBe(2);
  expect(received).toEqual([
    { bytes: [1, 2], sampleRate: 24_000 },
    { bytes: [3, 4], sampleRate: 24_000 },
  ]);
  socket.close();
  await expect.poll(() => deps.logger.lines.some((line) => line.msg === "call audio socket closed")).toBe(true);
});

// fails if: a socket opens without a token the API made
it("a socket with a forged token is refused before it opens", async () => {
  const { baseUrl, callAgentId } = await botWithSocket();
  const socket = new WebSocket(`${baseUrl}/0199e5c2-0000-7000-8000-000000000000.${callAgentId}.forged`);

  const outcome = await new Promise((resolve) => {
    socket.addEventListener("open", () => resolve("open"));
    socket.addEventListener("error", () => resolve("refused"));
  });

  expect(outcome).toBe("refused");
});

/** Attendee's frames of one participant's audio: `ms` of a tone, or of near-silence, in chunks of 20 ms at 16 kHz. */
function participantFrames(ref: string, parts: Array<{ ms: number; loud: boolean }>): string[] {
  const samples = parts.flatMap(({ ms, loud }) =>
    Array.from({ length: ms * 16 }, (_, i) =>
      Math.round((loud ? 6_000 : 40) * Math.sin((2 * Math.PI * 440 * i) / 16_000)),
    ),
  );
  const pcm = Buffer.alloc(samples.length * 2);
  for (const [i, value] of samples.entries()) pcm.writeInt16LE(value, i * 2);
  const frames: string[] = [];
  for (let i = 0; i < pcm.length; i += 640) {
    frames.push(
      JSON.stringify({
        trigger: "realtime_audio.per_participant",
        bot_id: "bot_1",
        data: {
          participant_uuid: ref,
          chunk: pcm.subarray(i, i + 640).toString("base64"),
          timestamp_ms: 1_700_000_000_000 + i / 32,
          sample_rate: 16_000,
        },
      }),
    );
  }
  return frames;
}

// fails if: a participant's audio that comes up the bot's socket is not transcribed into a line, or the line is not
// told to the call's workflow (#1043, listening)
it("a participant's turn sent up the bot's socket becomes a line told to the call's workflow", async () => {
  const transcriber = new FakeSpeechTranscriber().willHear("Atlas, qual é o prazo?");
  const { deps, audioUrl, told } = await botWithSocket(transcriber);
  await receiveMeetingBotEvent(deps, { kind: "state", botRef: "bot_1", state: "in_call" });
  await receiveMeetingBotEvent(deps, {
    kind: "presence",
    botRef: "bot_1",
    present: true,
    participant: { name: "Ada", ref: "spaces/x/devices/7" },
  });
  const socket = new WebSocket(audioUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  await expect.poll(() => deps.logger.lines.some((line) => line.msg === "call audio socket opened")).toBe(true);

  for (const frame of participantFrames("spaces/x/devices/7", [
    { ms: 300, loud: false },
    { ms: 900, loud: true },
    { ms: 600, loud: false },
  ])) {
    socket.send(frame);
  }

  await expect.poll(() => told.length).toBe(1);
  expect(transcriber.sessions.map((one) => one.commits)).toEqual([1]);
  socket.close();
});

// fails if: a message larger than any real audio frame is read into memory instead of closing the socket (#1043, review)
it("a message over the socket's size limit closes it as too big", async () => {
  const { audioUrl } = await botWithSocket();
  const socket = new WebSocket(audioUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  const closed = new Promise<number>((resolve) => socket.addEventListener("close", (event) => resolve(event.code)));

  socket.send("x".repeat(300 * 1024));

  // 1009: message too big (RFC 6455).
  expect(await closed).toBe(1009);
});
