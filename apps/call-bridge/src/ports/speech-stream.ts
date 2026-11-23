// #1043 (voice latency), #1217: the voice of an agent in a call, streamed: the reply's sentences in, 16-bit mono PCM
// out as it is made, so the first sentence sounds while the rest is synthesized. The first implementation is OpenAI's
// Realtime API; no type of its API appears here.

export type SpeechChunk = { pcm: Uint8Array; sampleRate: number };

/** A connection to the voice. */
export type SpeechSession = {
  /** Says each sentence in turn; rejects with a `SpeechStreamError` when the voice fails. */
  say(sentences: string[], options: { signal?: AbortSignal }): AsyncIterable<SpeechChunk>;
  close(): void;
};

export type StreamingSpeech = {
  /** The model, for the logs; never the text. */
  readonly model: string;
  /** The voices it speaks in; an agent's place in its call picks one, so two agents never sound alike. */
  readonly voices: readonly string[];
  open(options: { voice: string; signal?: AbortSignal }): Promise<SpeechSession>;
};

export class SpeechStreamError extends Error {
  /** #1219: the vendor's short error code (`INSUFFICIENT_QUOTA`), which the log takes; never its message (ADR-0014). */
  readonly code: string | undefined;
  constructor(code?: string) {
    super("The voice failed");
    this.name = "SpeechStreamError";
    this.code = code;
  }
}
