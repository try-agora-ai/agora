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
  /** False once the session is lost (the vendor's connection closed) or closed: it hears nothing more. */
  isOpen(): boolean;
};

export type SpeechTranscriber = {
  /** The model, for the logs; never the text. */
  readonly model: string;
  open(options: { signal?: AbortSignal }): Promise<TranscriptionSession>;
};

export class SpeechTranscriberError extends Error {
  readonly status: number | null;
  constructor(status: number | null) {
    super(`The speech transcriber failed${status === null ? "" : ` (status ${status})`}`);
    this.name = "SpeechTranscriberError";
    this.status = status;
  }
}
