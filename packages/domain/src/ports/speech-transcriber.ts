// #1043 (listening): a participant's speech to text, as it is spoken: their audio goes in while they talk, and the
// text comes out when their turn is committed. The first implementation is OpenAI's gpt-live-transcribe; no type of
// its API appears here.

/** One participant's stream of turns. */
export type TranscriptionSession = {
  /** Adds 16-bit mono PCM at `sampleRate` to the turn under way. */
  append(pcm: Uint8Array, sampleRate: number): void;
  /**
   * Ends the turn: resolves with its text, empty when nothing was said. Rejects with a `SpeechTranscriberError`. Turns
   * committed one after another resolve each with its own text, in whatever order they finish.
   */
  commit(): Promise<string>;
  close(): void;
};

export type SpeechTranscriber = {
  /** The model, for the logs; never the text. */
  readonly model: string;
  /**
   * `onLost` is called once if the session dies on its own (the provider closed it, the network failed); a session we
   * closed never calls it. A lost session takes no more audio and rejects every commit.
   */
  open(options: { signal?: AbortSignal; onLost?: () => void }): Promise<TranscriptionSession>;
};

export class SpeechTranscriberError extends Error {
  readonly status: number | null;
  constructor(status: number | null) {
    super(`The speech transcriber failed${status === null ? "" : ` (status ${status})`}`);
    this.name = "SpeechTranscriberError";
    this.status = status;
  }
}
