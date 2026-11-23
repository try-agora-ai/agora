import type { Pcm } from "./audio.ts";

// #1243 (ADR-0144): the call's room of the call media, as the gateway sees it. It enters as `meeting_<call>` with the
// API's token, publishes the meeting's audio as its track, hears the agents' tracks, and tells the room who speaks in
// the meeting. The first implementation is LiveKit (`@livekit/rtc-node`); no type of its SDK appears here.

/**
 * What the gateway tells the room about the meeting, on the data topic `MEETING_TOPIC` (ADR-0144), for the voice bridge
 * to put a name to each turn: who is in it, and who starts or stops speaking, with the time of the gateway's clock.
 */
export type MeetingMessage =
  | { type: "participants"; at: number; names: string[] }
  | { type: "speaking"; at: number; name: string; speaking: boolean };

export const MEETING_TOPIC = "agora.meeting";

export type ChannelListener = {
  /** A piece of what the agent `identity` (`agent_…`) says in the room. */
  agentAudio(identity: string, audio: Pcm): void;
};

export type ChannelConnection = {
  /** Puts a piece of the meeting's audio in the gateway's own track. */
  publish(audio: Pcm): void;
  send(message: MeetingMessage): Promise<void>;
  /** Resolves when the gateway is out of the room, whatever took it out. */
  readonly closed: Promise<void>;
  leave(): Promise<void>;
};

export type CallChannel = {
  /** Enters the room the token admits to; rejects when it cannot. */
  join(input: { url: string; token: string; listener: ChannelListener }): Promise<ChannelConnection>;
  /** Releases what the client holds; the process ends after it. */
  close(): Promise<void>;
};
