import { createHmac, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { MeetingBot } from "../../ports/meeting-bot.ts";
import type { SpeechChunk, StreamingSpeech } from "../../ports/speech-stream.ts";
import { fakeCallServices } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listEvents } from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { callAudioChannel, followCallAudio, readCallAudioFrame } from "./call-audio.ts";
import { listCallAgents } from "./calls.repo.ts";
import { receiveMeetingBotEvent } from "./receive-bot-event.ts";
import { speakCallReply } from "./speak-call-reply.ts";
import { startCall } from "./start-call.ts";

// #1043 (voice latency): with a realtime voice, a reply is spoken as it is made: its sentences become PCM frames on
// the call agent's audio channel (Valkey), which the API forwards to the bot's own WebSocket. Without that socket the
// reply is played as a file, as before. The bot's socket is opened with a token only the API can make.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const AUDIO = { url: "ws://api.test/internal/meeting-bot/audio", secret: "c2VjcmV0LW9mLXRoZS10ZXN0" };

/** A voice that says each sentence as one chunk of `bytes` zero bytes, or as `perSentence` says. */
function fakeVoice(perSentence: (sentence: string) => number[][]) {
  const said: string[][] = [];
  let opened = 0;
  const voice: StreamingSpeech = {
    voice: "fake/realtime",
    async open() {
      opened += 1;
      return {
        async *say(sentences): AsyncIterable<SpeechChunk> {
          said.push(sentences);
          for (const sentence of sentences) {
            for (const bytes of perSentence(sentence)) yield { pcm: new Uint8Array(bytes), sampleRate: 24_000 };
          }
        },
        close() {
          // Nothing to end.
        },
      };
    },
  };
  return { voice, said, opened: () => opened };
}

/** A meeting bot that records what it plays and joins, and writes audio frames as `frame:<bytes>@<rate>`. */
function recordingBot() {
  const base = fakeCallServices().meetingBot;
  const played: number[] = [];
  const joins: Array<{ audioUrl?: string }> = [];
  let next = 0;
  const bot: MeetingBot = {
    ...base,
    async join(input) {
      joins.push({ ...(input.audioUrl === undefined ? {} : { audioUrl: input.audioUrl }) });
      next += 1;
      return { botRef: `bot_${next}` };
    },
    playAudio: async (_botRef, mp3) => {
      played.push(mp3.length);
    },
    audioMessage: (chunk) => `frame:${chunk.pcm.length}@${chunk.sampleRate}`,
  };
  return { bot, played, joins };
}

async function callWithReply(services: ReturnType<typeof servicesWith>, account = ada) {
  const deps = makeTestDeps({ calls: services });
  const { owner, roomId, agentId } = await roomWithAgent(deps, account);
  const started = await startCall(deps, owner, {
    roomId,
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    agentIds: [agentId],
    eventId: randomUUID(),
  });
  if (!started.ok) throw new Error(started.error.code);
  const callId = started.value.callId;
  const [agent] = await listCallAgents(deps.db, owner, callId);
  if (!agent?.botRef) throw new Error("no bot");
  await receiveMeetingBotEvent(deps, { kind: "state", botRef: agent.botRef, state: "in_call" });
  await receiveMeetingBotEvent(deps, {
    kind: "utterance",
    botRef: agent.botRef,
    key: "k1",
    speaker: { name: "Ada", ref: "p1" },
    text: "Atlas, the deadline?",
    startedAt: 0,
    durationMs: 1_000,
  });
  const events = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
  const lineSeq = events.find((event) => event.type === "call.utterance")?.seq;
  if (lineSeq === undefined) throw new Error("no line");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: lineSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const posted = await postRunReply(deps, owner, { runId: run.runId, text: "It is Friday. I will remind you 🙂." });
  if (!posted.ok) throw new Error(posted.error.code);
  const input = { workspaceId: owner.workspaceId, callId, callAgentId: agent.id, runId: run.runId };
  return { deps, owner, input };
}

function servicesWith(bot: MeetingBot, voice: StreamingSpeech) {
  return {
    ...fakeCallServices(),
    meetingBot: bot,
    speech: { voice: "fake/file", synthesize: async () => new Uint8Array([9, 9, 9]) },
    speechStream: voice,
    audioSocket: AUDIO,
  };
}

// fails if: the reply is not streamed sentence by sentence to the bot's socket, a sentence's audio is not padded to
// Attendee's 100 ms slices (its tail would be dropped), the frames are out of order, or the file is played too
it("a reply is streamed as PCM, sentence by sentence, to the bot's audio socket when it is connected", async () => {
  const { bot, played, joins } = recordingBot();
  const voice = fakeVoice((sentence) =>
    sentence.startsWith("It is")
      ? [
          [1, 2, 3, 4],
          [5, 6],
        ]
      : [[7, 8]],
  );
  const { deps, input } = await callWithReply(servicesWith(bot, voice.voice));
  const [joined] = joins;
  if (joined?.audioUrl === undefined) throw new Error("the bot was not sent with its audio socket");
  const token = joined.audioUrl.slice(`${AUDIO.url}/`.length);
  const forwarded: string[] = [];
  const socket = await followCallAudio(deps, token, (message) => forwarded.push(message));
  expect(socket).not.toBeNull();
  const heard: Array<{ n: number; bytes: number }> = [];
  const leave = await deps.redis.subscribe(callAudioChannel(input.callAgentId), (raw) => {
    const frame = readCallAudioFrame(raw);
    if (frame !== null) heard.push({ n: frame.n, bytes: Buffer.from(frame.pcm, "base64").length });
  });

  const spoken = await speakCallReply(deps, input);

  await expect.poll(() => heard.length).toBe(5);
  await leave();
  await socket?.stop();
  expect(voice.said).toEqual([["It is Friday."], ["I will remind you."]]);
  // Sentence 1: 4 + 2 bytes, then silence to 4800 (100 ms at 24 kHz); sentence 2: 2 bytes, then silence to 4800.
  expect(heard).toEqual([
    { n: 0, bytes: 4 },
    { n: 1, bytes: 2 },
    { n: 2, bytes: 4_794 },
    { n: 3, bytes: 2 },
    { n: 4, bytes: 4_798 },
  ]);
  expect(forwarded).toEqual([
    "frame:4@24000",
    "frame:2@24000",
    "frame:4794@24000",
    "frame:2@24000",
    "frame:4798@24000",
  ]);
  // 9600 bytes of 16-bit mono at 24 kHz: 200 ms, and a margin.
  expect(spoken).toEqual({ status: "spoken", durationMs: 700 });
  expect(played).toEqual([]);
});

// fails if: a reply is streamed to nobody when the bot has no socket open, instead of being played as a file
it("without the bot's audio socket connected, the reply is played as a file", async () => {
  const { bot, played } = recordingBot();
  const voice = fakeVoice(() => [[1, 2]]);
  const { deps, input } = await callWithReply(servicesWith(bot, voice.voice));

  const spoken = await speakCallReply(deps, input);

  expect(spoken.status).toBe("spoken");
  expect(played).toEqual([3]);
  expect(voice.opened()).toBe(0);
});

// fails if: a forged token, or one of another workspace's call agent, opens a bot's audio socket
it("only a token the API made opens a call agent's audio socket", async () => {
  const { bot, joins } = recordingBot();
  const voice = fakeVoice(() => [[1, 2]]);
  const { deps } = await callWithReply(servicesWith(bot, voice.voice));
  const token = joins[0]?.audioUrl?.slice(`${AUDIO.url}/`.length) ?? "";
  const [workspaceId, callAgentId] = token.split(".");
  const other = await roomWithAgent(deps, bob);

  expect(await followCallAudio(deps, `${workspaceId}.${callAgentId}.forged`, () => undefined)).toBeNull();
  expect(await followCallAudio(deps, `${other.owner.workspaceId}.${callAgentId}.forged`, () => undefined)).toBeNull();
  expect(await followCallAudio(deps, "nonsense", () => undefined)).toBeNull();
  const real = await followCallAudio(deps, token, () => undefined);
  expect(real).not.toBeNull();
  await real?.stop();
});

/** A token signed as the API signs it, for any pair: only the lookup by workspace can refuse it. */
function signedToken(workspaceId: string, callAgentId: string): string {
  const payload = `${workspaceId}.${callAgentId}`;
  const mac = createHmac("sha256", Buffer.from(AUDIO.secret, "base64"))
    .update(`agora-call-audio:${payload}`)
    .digest("base64url");
  return `${payload}.${mac}`;
}

// fails if: a validly signed token that pairs one workspace with another workspace's call agent opens its socket
// (#1043, review)
it("a validly signed token of another workspace's call agent opens nothing", async () => {
  const { bot, joins } = recordingBot();
  const voice = fakeVoice(() => [[1, 2]]);
  const { deps } = await callWithReply(servicesWith(bot, voice.voice));
  const token = joins[0]?.audioUrl?.slice(`${AUDIO.url}/`.length) ?? "";
  const [workspaceId, callAgentId] = token.split(".");
  if (!workspaceId || !callAgentId) throw new Error("no token");
  const other = await roomWithAgent(deps, bob);

  // The signature itself holds: the same signer gives back the API's own token for the real pair.
  expect(signedToken(workspaceId, callAgentId)).toBe(token);
  expect(await followCallAudio(deps, signedToken(other.owner.workspaceId, callAgentId), () => undefined)).toBeNull();
});
