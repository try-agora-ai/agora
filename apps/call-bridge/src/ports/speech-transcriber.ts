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
  /** #1219: what the session was lost with, for the log; null while open or once closed by us. */
  failure(): SpeechTranscriberError | null;
};

export type SpeechTranscriber = {
  /** The model, for the logs; never the text. */
  readonly model: string;
  /**
   * #1219: `vocabulary`, the names the speech is likely to hold (the call's agents): without them the model mishears a
   * name ("Atlas" as "Atualus") and the person's call by name is lost.
   */
  open(options: { signal?: AbortSignal; vocabulary?: readonly string[] }): Promise<TranscriptionSession>;
};

export class SpeechTranscriberError extends Error {
  readonly status: number | null;
  /** #1219: the vendor's short error code (`INVALID_API_KEY`), which the log takes; never its message (ADR-0014). */
  readonly code: string | undefined;
  constructor(status: number | null, code?: string) {
    super(`The speech transcriber failed${status === null ? "" : ` (status ${status})`}`);
    this.name = "SpeechTranscriberError";
    this.status = status;
    this.code = code;
  }
}

/**
 * #1267: the codes (of the closed list in `adapters/openai/realtime-socket.ts`) that trying again does not mend: a key
 * refused, a quota spent, a model that does not exist. Every session of the bridge shares the key and the model, so
 * one of them stops the listening of the call; a deploy with the right ones starts the bridge again.
 */
const PERMANENT_CODES: ReadonlySet<string> = new Set([
  "INVALID_API_KEY",
  "AUTHENTICATION_ERROR",
  "PERMISSION_ERROR",
  "INSUFFICIENT_PERMISSIONS",
  "INSUFFICIENT_QUOTA",
  "MODEL_NOT_FOUND",
  "INVALID_MODEL",
  "MODEL_NOT_AVAILABLE",
  "UNSUPPORTED_MODEL",
]);

export const isPermanentFailure = (code: string | undefined): boolean =>
  code !== undefined && PERMANENT_CODES.has(code);
