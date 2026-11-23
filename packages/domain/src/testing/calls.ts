import { randomUUID } from "node:crypto";
import { listCallAgents } from "../modules/calls/calls.repo.ts";
import { endCall } from "../modules/calls/end-call.ts";
import { receiveMeetingBotEvent } from "../modules/calls/receive-bot-event.ts";
import { startCall } from "../modules/calls/start-call.ts";
import type { AuthContext } from "../platform/auth-context.ts";
import type { CallMedia, CallMediaEvent } from "../ports/call-media.ts";
import type { CallSessions } from "../ports/call-sessions.ts";
import type { MeetingBot } from "../ports/meeting-bot.ts";
import type { makeTestDeps } from "./deps.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

/** #1043: a meeting bot that answers each join with the next bot reference (`bot_1`, `bot_2`…) and does nothing else. */
function fakeMeetingBot(): MeetingBot {
  let next = 0;
  return {
    async join() {
      next += 1;
      return { botRef: `bot_${next}` };
    },
    leave: async () => undefined,
    forget: async () => undefined,
    state: async () => null,
    playAudio: async () => undefined,
    sendChat: async () => undefined,
    readWebhook: () => null,
  };
}

/** #1043: the calls' services for `makeTestDeps({ calls })`, with a fake meeting bot and no workflows. */
export const fakeCallServices = () => ({
  meetingBot: fakeMeetingBot(),
  webhookUrl: "http://api.test/hook",
  sessions: recordingCallSessions().sessions,
});

/** #1217: the calls' workflows faked: what each one was told, in order. */
export function recordingCallSessions() {
  const told: Array<{
    kind: "watch" | "line" | "speech_ended" | "ended";
    callId: string;
    seq?: number;
    runId?: string;
  }> = [];
  const sessions: CallSessions = {
    watch: async ({ callId }) => void told.push({ kind: "watch", callId }),
    tellLine: async ({ callId, seq }) => void told.push({ kind: "line", callId, seq }),
    tellSpeechEnded: async ({ callId, runId }) => void told.push({ kind: "speech_ended", callId, runId }),
    tellEnded: async ({ callId }) => void told.push({ kind: "ended", callId }),
  };
  return { sessions, told };
}

/**
 * #1043: a Google Meet call of `roomId` with `agentId`, its bot in the meeting, and `lines` spoken in it by Ada; ended
 * when `end` says so. Needs `makeTestDeps({ calls: fakeCallServices() })`.
 */
export async function callWithLines(
  deps: TestDeps,
  owner: AuthContext,
  input: { roomId: string; agentId: string; lines: string[]; end: boolean },
): Promise<{ callId: string }> {
  const started = await startCall(deps, owner, {
    roomId: input.roomId,
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    agentIds: [input.agentId],
    eventId: randomUUID(),
  });
  if (!started.ok) throw new Error(started.error.code);
  const callId = started.value.callId;
  const [bot] = await listCallAgents(deps.db, owner, callId);
  if (!bot?.botRef) throw new Error("the call's bot was not sent");
  const botRef = bot.botRef;
  await receiveMeetingBotEvent(deps, { kind: "state", botRef, state: "in_call" });
  for (const [index, text] of input.lines.entries()) {
    await receiveMeetingBotEvent(deps, {
      kind: "utterance",
      botRef,
      key: `${botRef}:${index}`,
      speaker: { name: "Ada", ref: "p1" },
      text,
      startedAt: index,
      durationMs: 1000,
    });
  }
  if (input.end) {
    const ended = await endCall(deps, owner, { roomId: input.roomId, callId });
    if (!ended.ok) throw new Error(ended.error.code);
  }
  return { callId };
}

/** #1214: the `Authorization` the fake call media takes as a good signature of a webhook; any other is refused. */
export const FAKE_CALL_MEDIA_SIGNATURE = "fake-livekit-signature";

export type FakeCallMedia = CallMedia & {
  /** The rooms opened, closed and the tokens given, in order. */
  readonly opened: string[];
  readonly closed: string[];
  readonly tokens: Array<Parameters<CallMedia["joinToken"]>[0]>;
};

/**
 * #1214: the media of the calls for `makeTestDeps({ callMedia })`: keeps what it was asked, gives a token that names
 * who and where, and reads a webhook (its body is the event itself) only with `FAKE_CALL_MEDIA_SIGNATURE`.
 */
export function fakeCallMedia(): FakeCallMedia {
  const opened: string[] = [];
  const closed: string[] = [];
  const tokens: FakeCallMedia["tokens"] = [];
  return {
    url: "wss://media.test",
    opened,
    closed,
    tokens,
    async openRoom(room) {
      opened.push(room);
    },
    async joinToken(input) {
      tokens.push(input);
      return `token:${input.identity}@${input.room}`;
    },
    async closeRoom(room) {
      closed.push(room);
    },
    async readWebhook(rawBody, headers) {
      if (headers.authorization !== FAKE_CALL_MEDIA_SIGNATURE) return null;
      const event: CallMediaEvent = JSON.parse(rawBody);
      return event;
    },
  };
}
