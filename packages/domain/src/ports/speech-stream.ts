// #1043 (voice latency): the voice of an agent in a call, streamed: the reply's sentences in, 16-bit mono PCM out as it
// is made, so the first sentence sounds while the rest is synthesized. The first implementation is OpenAI's Realtime
// API; the file-based `SpeechSynthesizer` stays as the fallback.

export type SpeechChunk = { pcm: Uint8Array; sampleRate: number };

/** A connection to the voice, opened before the reply exists so its setup is not on the reply's path. */
export type SpeechSession = {
  /** Says each sentence in turn; rejects with a `SpeechSynthesizerError` when the voice fails. */
  say(sentences: string[], options: { signal?: AbortSignal }): AsyncIterable<SpeechChunk>;
  close(): void;
};

export type StreamingSpeech = {
  /** The model and voice, for the logs; never the text. */
  readonly voice: string;
  open(options: { signal?: AbortSignal }): Promise<SpeechSession>;
};
