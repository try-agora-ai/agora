import type { MeetingGatewayUsageBody } from "@agora/contracts";
import type { AgoraApi, GatewayState, MeetingAssignment } from "../ports/agora-api.ts";
import type { Pcm } from "../ports/audio.ts";
import type { CallChannel, ChannelConnection, ChannelListener, MeetingMessage } from "../ports/call-channel.ts";
import {
  type Meeting,
  type MeetingBrowser,
  MeetingJoinError,
  type MeetingListener,
  type MeetingPerson,
} from "../ports/meeting-browser.ts";

// #1243: the meeting gateway's outside world faked: the API, the meeting's browser and the call's room. Each keeps
// what it was told, and lets the test say what happens next.

/** A meeting waiting for the gateway, as the API hands it. */
export function assignment(callId = "call_01"): MeetingAssignment {
  return {
    callId,
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    name: "Atlas (Ágora IA)",
    notice: 'Hi, I\'m Atlas. To have me leave, write "leave" in this chat.',
    livekit: { url: "wss://media.test", room: callId, token: `token:meeting@${callId}` },
  };
}

export class FakeAgoraApi implements AgoraApi {
  readonly waiting: MeetingAssignment[] = [];
  readonly reports: Array<{ callId: string; state: GatewayState }> = [];
  /** The API wants the gateway out of these calls. */
  readonly leaving = new Set<string>();
  private reported = Promise.withResolvers<void>();

  async claim() {
    return this.waiting.shift() ?? null;
  }
  /** #1339: each usage report taken, in order; `leaveForCredits` is its answer. */
  readonly usage: Array<{ callId: string } & MeetingGatewayUsageBody> = [];
  leaveForCredits = false;
  /** #1339: how many of the next usage reports fail, as an API that restarts does. */
  failUsage = 0;
  /** #1339: runs as each state is told, before it is answered: a test moves its clock there, as a slow API would. */
  whileReporting: (state: GatewayState) => void = () => undefined;

  async reportUsage(callId: string, usage: MeetingGatewayUsageBody) {
    if (this.failUsage > 0) {
      this.failUsage -= 1;
      throw new Error("FakeAgoraApi: the API failed");
    }
    this.usage.push({ callId, ...usage });
    return { leave: this.leaveForCredits };
  }

  async report(callId: string, state: GatewayState) {
    this.whileReporting(state);
    this.reports.push({ callId, state });
    this.reported.resolve();
    this.reported = Promise.withResolvers<void>();
    return { leave: this.leaving.has(callId) };
  }
  /** The states told, in order, without the repeats of the heartbeat. */
  states(): GatewayState[] {
    return this.reports.map((one) => one.state).filter((state, i, all) => i === 0 || all[i - 1] !== state);
  }
  /** Resolves once `state` was told. */
  async told(state: GatewayState): Promise<void> {
    while (!this.reports.some((one) => one.state === state)) await this.reported.promise;
  }
}

type Admission =
  | { kind: "admit" }
  | { kind: "refuse"; error: MeetingJoinError }
  | { kind: "lobby" }
  /** At the door until the gateway gives up, and let in right after, as a browser still finishing its join does. */
  | { kind: "late" };

export class FakeMeeting implements Meeting {
  readonly played: Array<{ source: string; audio: Pcm }> = [];
  readonly chats: string[] = [];
  failChat = false;
  closed = false;
  private readonly end = Promise.withResolvers<void>();
  readonly ended = this.end.promise;
  readonly listener: MeetingListener;
  constructor(listener: MeetingListener) {
    this.listener = listener;
  }

  play(source: string, audio: Pcm) {
    this.played.push({ source, audio });
  }
  async sendChat(text: string) {
    if (this.failChat) throw new Error("The chat did not confirm");
    this.chats.push(text);
  }
  async leave() {
    this.closed = true;
  }
  /** The meeting ends, or the host removes the guest. */
  finish() {
    this.end.resolve();
  }
  people(people: MeetingPerson[]) {
    this.listener.participants(people);
  }
}

export class FakeMeetingBrowser implements MeetingBrowser {
  readonly joins: Array<{ url: string; name: string; profileDir: string; lobbyMs: number }> = [];
  admission: Admission = { kind: "admit" };
  failChat = false;
  /** What the meeting says while the guest is being let in, before `join` resolves (a real browser hears early). */
  beforeAdmission: ((listener: MeetingListener) => void) | null = null;
  meeting: FakeMeeting | null = null;
  private joined = Promise.withResolvers<FakeMeeting>();

  async join(input: Parameters<MeetingBrowser["join"]>[0]): Promise<Meeting> {
    this.joins.push({ url: input.url, name: input.name, profileDir: input.profileDir, lobbyMs: input.lobbyMs });
    if (this.admission.kind === "refuse") throw this.admission.error;
    if (this.admission.kind === "late") {
      input.listener.lobby();
      await new Promise((resolve) => input.signal.addEventListener("abort", resolve, { once: true }));
    }
    if (this.admission.kind === "lobby") {
      input.listener.lobby();
      // Waits at the door until the gateway gives up.
      await new Promise((_, reject) =>
        input.signal.addEventListener("abort", () => reject(new MeetingJoinError("failed", "aborted")), {
          once: true,
        }),
      );
    }
    this.beforeAdmission?.(input.listener);
    const meeting = new FakeMeeting(input.listener);
    meeting.failChat = this.failChat;
    this.meeting = meeting;
    this.joined.resolve(meeting);
    return meeting;
  }
  /** Resolves with the meeting once the guest is in. */
  inMeeting(): Promise<FakeMeeting> {
    return this.joined.promise;
  }
}

export class FakeCallChannel implements CallChannel {
  readonly published: Pcm[] = [];
  readonly messages: MeetingMessage[] = [];
  readonly joins: Array<{ url: string; token: string }> = [];
  left = false;
  private listener: ChannelListener | null = null;

  async join(input: Parameters<CallChannel["join"]>[0]): Promise<ChannelConnection> {
    this.joins.push({ url: input.url, token: input.token });
    this.listener = input.listener;
    const closed = Promise.withResolvers<void>();
    return {
      publish: (audio) => void this.published.push(audio),
      send: async (message) => void this.messages.push(message),
      closed: closed.promise,
      leave: async () => {
        this.left = true;
        closed.resolve();
      },
    };
  }
  closedAll = false;
  async close() {
    this.closedAll = true;
  }
  /** An agent speaks in the room. */
  agentSays(identity: string, audio: Pcm) {
    this.listener?.agentAudio(identity, audio);
  }
}
