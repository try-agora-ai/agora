import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { receiveBridgeUtterance } from "../modules/calls/call-bridge.ts";
import { endCall } from "../modules/calls/end-call.ts";
import { startCall } from "../modules/calls/start-call.ts";
import type { AuthContext } from "../platform/auth-context.ts";
import { type CallMedia, CallMediaError, type CallMediaEvent } from "../ports/call-media.ts";
import type { CallSessions } from "../ports/call-sessions.ts";
import type { MeetingGateway } from "../ports/meeting-gateway.ts";
import type { makeTestDeps } from "./deps.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

/** #1043, #1217: the calls' services for `makeTestDeps({ calls })`, with the workflows faked. */
export const fakeCallServices = () => ({
  sessions: recordingCallSessions().sessions,
});

/** #1217: the calls' workflows faked: what each one was told, in order. */
export function recordingCallSessions() {
  const told: Array<{
    kind: "watch" | "line" | "speech_ended" | "ended";
    callId: string;
    seq?: number;
    people?: string[];
    runId?: string;
  }> = [];
  const sessions: CallSessions = {
    watch: async ({ callId }) => void told.push({ kind: "watch", callId }),
    tellLine: async ({ callId, seq, people }) =>
      void told.push({ kind: "line", callId, seq, ...(people && { people }) }),
    tellSpeechEnded: async ({ callId, runId }) => void told.push({ kind: "speech_ended", callId, runId }),
    tellEnded: async ({ callId }) => void told.push({ kind: "ended", callId }),
  };
  return { sessions, told };
}

/**
 * #1043: a call inside `roomId` with `agentId` and `lines` said in it by who started it, as the voice bridge hears them
 * (#1230: no longer through a meeting bot); ended when `end` says so. Needs `makeTestDeps({ callMedia })`.
 */
export async function callWithLines(
  deps: TestDeps,
  owner: AuthContext,
  input: { roomId: string; agentId: string; lines: string[]; end: boolean },
): Promise<{ callId: string }> {
  const started = await startCall(deps, owner, {
    roomId: input.roomId,
    agentIds: [input.agentId],
    eventId: randomUUID(),
  });
  if (!started.ok) throw new Error(started.error.code);
  const callId = started.value.callId;
  for (const [index, text] of input.lines.entries()) {
    const heard = await receiveBridgeUtterance(deps, {
      callId,
      speaker: toPublicId("user", owner.userId),
      key: `line-${index}`,
      text,
      durationMs: 1000,
    });
    if (!heard.ok || heard.value === null) throw new Error("the call's line was not written");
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
  /** The rooms opened, closed, the tokens given and who was taken out of a room, in order. */
  readonly opened: string[];
  readonly closed: string[];
  readonly tokens: Array<Parameters<CallMedia["joinToken"]>[0]>;
  readonly removed: Array<Parameters<CallMedia["removeParticipant"]>[0]>;
  /** #1294: who is in each room, by identity, as `listParticipants` answers; a room not set has nobody. */
  readonly participants: Map<string, string[]>;
  /** #1294: `listParticipants` fails, as a media server that does not answer. */
  failList: boolean;
};

/**
 * #1214: the media of the calls for `makeTestDeps({ callMedia })`: keeps what it was asked, gives a token that names
 * who and where, and reads a webhook (its body is the event itself) only with `FAKE_CALL_MEDIA_SIGNATURE`.
 */
export function fakeCallMedia(): FakeCallMedia {
  const opened: string[] = [];
  const closed: string[] = [];
  const tokens: FakeCallMedia["tokens"] = [];
  const removed: FakeCallMedia["removed"] = [];
  const participants = new Map<string, string[]>();
  const media: FakeCallMedia = {
    url: "wss://media.test",
    opened,
    closed,
    tokens,
    removed,
    participants,
    failList: false,
    async listParticipants(room) {
      if (media.failList) throw new CallMediaError("list_participants", 503);
      return participants.get(room) ?? [];
    },
    async openRoom(room) {
      opened.push(room);
    },
    async joinToken(input) {
      tokens.push(input);
      return `token:${input.identity}@${input.room}`;
    },
    async removeParticipant(input) {
      removed.push(input);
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
  return media;
}

export type FakeMeetingGateway = MeetingGateway & {
  /** What each attend was asked, and the calls left, in order. */
  readonly attended: Array<Parameters<MeetingGateway["attend"]>[0]>;
  readonly left: string[];
};

/**
 * #1230 (ADR-0143): the meeting gateway for `makeTestDeps({ meetingGateway })`: keeps what it was asked; `failAttend`
 * makes every attend throw, as a gateway that is down.
 */
export function fakeMeetingGateway(options: { failAttend?: boolean } = {}): FakeMeetingGateway {
  const attended: FakeMeetingGateway["attended"] = [];
  const left: string[] = [];
  return {
    attended,
    left,
    async attend(input) {
      if (options.failAttend) throw new Error("The meeting gateway is down");
      attended.push(input);
    },
    async state(callId) {
      if (left.includes(callId)) return "left";
      return attended.some((one) => one.callId === callId) ? "joining" : null;
    },
    async leave(callId) {
      left.push(callId);
    },
  };
}
