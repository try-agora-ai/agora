import type { AgentVoice, HeardAudio, Hearing, MediaConnection, MediaRoom } from "../ports/media-room.ts";

type Joined = { token: string; listens: boolean; hearing?: Hearing; left: boolean; close(): void };

/** #1217: what the room heard of the agents' voices, in order: audio played, a reply heard to its end, a cut. */
export type VoiceEvent = { token: string; kind: "audio" | "end" | "cut"; bytes?: number };

/**
 * #1216: the media server faked: who entered with which token, and whether they listen. `speak` publishes a
 * participant's audio, which only the listening participant receives, and only for a track it took. A token in
 * `refuse` cannot enter; `closeRoom` takes everyone out, as the server closing the room does.
 */
export class FakeMediaRoom implements MediaRoom {
  readonly joined: Joined[] = [];
  readonly refuse = new Set<string>();
  /** #1217: every agent's voice, in the order the room heard it. */
  readonly voices: VoiceEvent[] = [];
  /** #1217: the replies still sounding, by token: each ends when the test lets it (`heardToEnd`), or is cut. */
  private readonly sounding = new Map<string, PromiseWithResolvers<void>>();
  /** Joins with these tokens wait until the test lets them through. */
  private readonly held = new Map<string, PromiseWithResolvers<void>>();

  /** The next join with `token` waits; the returned function lets it through. */
  hold(token: string): () => void {
    const gate = Promise.withResolvers<void>();
    this.held.set(token, gate);
    return () => gate.resolve();
  }

  /** Whether a join with `token` is waiting. */
  waiting(token: string): boolean {
    return this.held.has(token) && this.pending.has(token);
  }
  private readonly pending = new Set<string>();

  async join(input: { url: string; token: string; hearing?: Hearing }): Promise<MediaConnection> {
    const gate = this.held.get(input.token);
    if (gate !== undefined) {
      this.pending.add(input.token);
      await gate.promise;
      this.held.delete(input.token);
      this.pending.delete(input.token);
    }
    if (this.refuse.has(input.token)) throw new Error("FakeMediaRoom: refused");
    const closed = Promise.withResolvers<void>();
    const entry: Joined = {
      token: input.token,
      listens: input.hearing !== undefined,
      ...(input.hearing === undefined ? {} : { hearing: input.hearing }),
      left: false,
      close: () => closed.resolve(),
    };
    this.joined.push(entry);
    return {
      voice: this.voiceOf(input.token),
      closed: closed.promise,
      leave: async () => {
        entry.left = true;
        closed.resolve();
      },
    };
  }

  private voiceOf(token: string): AgentVoice {
    const sounding = () => {
      let one = this.sounding.get(token);
      if (one === undefined) {
        one = Promise.withResolvers<void>();
        this.sounding.set(token, one);
      }
      return one;
    };
    return {
      play: async (pcm) => {
        sounding();
        this.voices.push({ token, kind: "audio", bytes: pcm.length });
      },
      finished: () => sounding().promise,
      cut: () => {
        this.voices.push({ token, kind: "cut" });
        this.sounding.get(token)?.resolve();
        this.sounding.delete(token);
      },
    };
  }

  /** #1217: whether the agent with `token` is sounding a reply now. */
  isSounding(token: string): boolean {
    return this.sounding.has(token);
  }

  /** #1217: the reply the agent with `token` is saying was heard to its end. */
  heardToEnd(token: string): void {
    this.voices.push({ token, kind: "end" });
    this.sounding.get(token)?.resolve();
    this.sounding.delete(token);
  }

  /** Who is in the room now, by token. */
  present(): string[] {
    return this.joined.filter((one) => !one.left).map((one) => one.token);
  }

  /** `identity` publishes `audio`: the tracks the listening participant took receive it. */
  speak(identity: string, audio: HeardAudio): void {
    for (const one of this.joined) {
      if (!one.left && one.hearing?.wants(identity)) one.hearing.audio(identity, audio);
    }
  }

  /** Whether the client was released. */
  released = false;

  async close(): Promise<void> {
    this.released = true;
  }

  /** #1255: `identity` sends `message` on the room's data channel, on `topic`, as JSON. */
  send(identity: string, topic: string, message: unknown): void {
    const payload = new TextEncoder().encode(JSON.stringify(message));
    for (const one of this.joined) if (!one.left) one.hearing?.data?.(identity, topic, payload);
  }

  /** `identity` stops publishing (their microphone reconnects, or they leave). */
  stop(identity: string): void {
    for (const one of this.joined) if (!one.left) one.hearing?.gone(identity);
  }

  closeRoom(): void {
    for (const one of this.joined) one.close();
  }
}
