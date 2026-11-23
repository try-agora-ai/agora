import type { SpeechChunk } from "./speech-stream.ts";

// #1218 (ADR-0139): an agent's speech-to-speech voice in a call. A realtime voice model hears the people of the call and
// talks for the agent (confirms, asks for a moment), but never does the work: what it takes for work comes out as a
// delegation, which only the Run answers, through the bridge. The first implementation is OpenAI's GPT-Live; no type of
// its API appears here.

/** What a session tells the bridge, as it happens. */
export type VoiceSessionEvents = {
  /** The model took what it heard as work for the agent: answered with `answer`, or turned down with `refuse`. */
  delegated(delegationId: string): void;
  /** The model's voice, 16-bit mono PCM, as it is made; the bridge decides whether the room hears it. */
  audio(chunk: SpeechChunk): void;
  /**
   * The session ended on its own (the vendor's connection closed): it hears and says nothing more. #1219: with why, as
   * the vendor's code, for the log.
   */
  lost(error: VoiceSessionError): void;
};

/** One agent's session. */
export type VoiceSession = {
  /** The people's audio, mixed: 16-bit mono PCM at `sampleRate`. Never an agent's voice (ADR-0117). */
  hear(pcm: Uint8Array, sampleRate: number): void;
  /** The Run's reply to a delegation, for the model to say. */
  answer(delegationId: string, text: string): void;
  /** Not the agent's turn: the model drops the delegation and its confirmation, and keeps listening. */
  refuse(delegationId: string): void;
  close(): void;
};

export type SpeechToSpeech = {
  /** The model, for the logs; never the text. */
  readonly model: string;
  /** The voices it speaks in; an agent's place in its call picks one, so two agents never sound alike. */
  readonly voices: readonly string[];
  /** Opens the session of the agent called `agentName`; rejects with a `VoiceSessionError` when it cannot. */
  open(options: {
    agentName: string;
    voice: string;
    events: VoiceSessionEvents;
    signal?: AbortSignal;
  }): Promise<VoiceSession>;
};

export class VoiceSessionError extends Error {
  /** #1219: the vendor's short error code (`MODEL_NOT_FOUND`), which the log takes; never its message (ADR-0014). */
  readonly code: string | undefined;
  constructor(code?: string) {
    super("The voice session failed");
    this.name = "VoiceSessionError";
    this.code = code;
  }
}
