import type { Pcm } from "./audio.ts";

// #1243 (ADR-0144): the external meeting (Google Meet first), as the gateway sees it: a browser of its own joins it as
// a visible guest, hears the others and speaks through a virtual microphone. The first implementation is our vendored
// copy of `@vibeconferencing/calls` over `playwright-core` and Chrome; no type of theirs appears here.

/** Someone in the meeting as the meeting shows them; `self` is the gateway's own guest. */
export type MeetingPerson = { name: string; self: boolean };

/** What the meeting tells the gateway while it is in it. Names stay in memory: they never reach a log. */
export type MeetingListener = {
  /** Waiting for the host to let the guest in. */
  lobby(): void;
  /** The others in the meeting, mixed, as the guest hears them. */
  audio(audio: Pcm): void;
  participants(people: MeetingPerson[]): void;
  speaking(change: { name: string; speaking: boolean }): void;
  /** A message someone else wrote in the meeting's chat. */
  chat(text: string): void;
};

export type Meeting = {
  /** Plays `audio` of `source` through the guest's microphone; each source is mixed with the others. */
  play(source: string, audio: Pcm): void;
  /** Rejects when the meeting did not confirm it. */
  sendChat(text: string): Promise<void>;
  /** Resolves when the guest is out by the meeting's doing: it ended, or someone removed the guest. */
  readonly ended: Promise<void>;
  /** Takes the guest out and closes the browser; safe to repeat. */
  leave(): Promise<void>;
};

/**
 * Why a join did not end in the meeting: `denied` when the host or the platform refused the guest (or never let it
 * in), `failed` for anything else. `code` names the cause for the logs, never a person or the link.
 */
export class MeetingJoinError extends Error {
  readonly outcome: "denied" | "failed";
  readonly code: string;
  constructor(outcome: "denied" | "failed", code: string) {
    super(`The meeting was not joined (${code})`);
    this.name = "MeetingJoinError";
    this.outcome = outcome;
    this.code = code;
  }
}

export type MeetingBrowser = {
  /**
   * Opens a browser with the profile at `profileDir` and asks to join the meeting at `url` as `name`, waiting up to
   * `lobbyMs` for the host. Resolves once in; rejects with a `MeetingJoinError`, or when `signal` aborts.
   */
  join(input: {
    url: string;
    name: string;
    profileDir: string;
    lobbyMs: number;
    signal: AbortSignal;
    listener: MeetingListener;
  }): Promise<Meeting>;
};
