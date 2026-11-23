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
};

export type MediaConnection = {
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
