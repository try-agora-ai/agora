// #1216 (ADR-0140): the bridge's side of the media server: a participant enters the room of a call with a token the API
// gave, and the one that listens hears each other participant on their own track. The first implementation is LiveKit
// (`@livekit/rtc-node`); no type of its SDK appears here.

/** A piece of one participant's track: 16-bit mono PCM at `sampleRate`. */
export type HeardAudio = { pcm: Uint8Array; sampleRate: number };

/** What the listening participant does with the others: which tracks it takes, and what it hears on them. */
export type Hearing = {
  /** Whether to take the track of `identity`; a track not taken is never received. */
  wants(identity: string): boolean;
  audio(identity: string, audio: HeardAudio): void;
  /** `identity` left the room or stopped publishing; `broken` when their track failed while it was read. */
  gone(identity: string, reason?: "broken"): void;
  /**
   * #1255: a message `identity` sent on the room's data channel, on `topic`. Only the meeting gateway may send one
   * (ADR-0144): who speaks in an external meeting.
   */
  data?(identity: string, topic: string | undefined, payload: Uint8Array): void;
};

/**
 * #1217: the agent's own track, which it publishes from the moment it enters: silence until it speaks. Its audio is
 * 16-bit mono PCM; what is played is buffered a little ahead, so the agent sounds without gaps.
 */
export type AgentVoice = {
  /** Plays `pcm`; resolves once it is buffered, waiting when the buffer is full (the pace of real time). */
  play(pcm: Uint8Array, sampleRate: number): Promise<void>;
  /** Resolves when what was played has been heard to the end, or was cut. */
  finished(): Promise<void>;
  /** Stops at once: what is buffered is dropped, and a `finished` under way resolves. */
  cut(): void;
};

export type MediaConnection = {
  /** #1217: the agent's voice in the room. */
  readonly voice: AgentVoice;
  /** Resolves when the participant is out of the room, whatever took it out (the room closed, the network, `leave`). */
  readonly closed: Promise<void>;
  leave(): Promise<void>;
};

export type MediaRoom = {
  /** Enters the room the token admits to; rejects when it cannot. With `hearing`, this participant listens. */
  join(input: { url: string; token: string; hearing?: Hearing }): Promise<MediaConnection>;
  /** Releases what the client holds, once every participant left; the process ends after it. */
  close(): Promise<void>;
};
