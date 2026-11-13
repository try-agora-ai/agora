// #1043: the voice of an agent in a call: text to an mp3. The first implementation is OpenAI's text-to-speech.

export type SpeechSynthesizer = {
  /** The model and voice, for the logs; never the text. */
  readonly voice: string;
  synthesize(text: string, options: { signal?: AbortSignal }): Promise<Uint8Array>;
};

export class SpeechSynthesizerError extends Error {
  readonly status: number | null;
  constructor(status: number | null) {
    super(`The speech synthesizer failed${status === null ? "" : ` (status ${status})`}`);
    this.name = "SpeechSynthesizerError";
    this.status = status;
  }
}
