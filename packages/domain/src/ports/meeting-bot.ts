// #1043: a bot that joins a video call for an agent, hears it through the meeting's captions and plays audio in it.
// The first implementation is Attendee, self-hosted (ADR-0118); Recall.ai is the plan B behind this same port. No type
// of a vendor appears here.

/** Where a bot of the call is, as the meeting bot reports it. */
export type MeetingBotState = "joining" | "waiting_room" | "in_call" | "left" | "failed";

/** What a webhook of the meeting bot tells, already verified and translated. Text only in `utterance`. */
export type MeetingBotEvent =
  | {
      kind: "utterance";
      botRef: string;
      /** Unique per line and per bot; the same line sent again has the same key. */
      key: string;
      speaker: { name: string; ref: string | null };
      text: string;
      /** When the line started, in ms since the epoch, by the meeting's clock. */
      startedAt: number;
      durationMs: number;
      /** #1043 (listening): heard from the participant's own audio by Agora; Meet's captions when absent. */
      source?: "audio";
    }
  | { kind: "state"; botRef: string; state: MeetingBotState }
  | { kind: "speech"; botRef: string; speaking: boolean; participant: { name: string; ref: string | null } }
  | { kind: "presence"; botRef: string; present: boolean; participant: { name: string; ref: string | null } }
  | { kind: "ignored" };

/** #1043 (listening): a chunk of one participant's audio, from the bot's audio socket. */
export type ParticipantAudio = { participantRef: string; pcm: Uint8Array; sampleRate: number; at: number };

export type MeetingBot = {
  /** Sends a bot named `botName` to the meeting; resolves with the bot's reference once the vendor accepted it. */
  join(input: {
    meetingUrl: string;
    botName: string;
    /** Where the vendor delivers the webhooks of this bot. */
    webhookUrl: string;
    /** When to join, for a scheduled meeting; now when absent. */
    joinAt?: Date;
    /** The names of the other bots of the call: a bot alone with them is alone in the meeting, and leaves. */
    otherBotNames: string[];
    /**
     * #1043 (voice latency): where the bot opens its realtime audio socket, to take the agent's voice as it is made;
     * none, and the bot only plays files.
     */
    audioUrl?: string;
    /**
     * #1043 (listening): also send each participant's own audio on that socket, for the API to transcribe instead of
     * waiting for the meeting's captions.
     */
    participantAudio?: boolean;
  }): Promise<{ botRef: string }>;
  /** Where the bot is now, asked of the meeting bot itself; null when it does not know the bot. */
  state(botRef: string): Promise<MeetingBotState | null>;
  /** Deletes what the meeting bot kept of a bot that left (its lines, its webhooks); best effort, before it ended too. */
  forget(botRef: string): Promise<void>;
  /** Takes the bot out of the meeting; a bot that already left is a success. */
  leave(botRef: string): Promise<void>;
  /**
   * #1043 (voice latency): a chunk of 16-bit mono PCM as the vendor's message on the bot's realtime audio socket;
   * absent when the vendor has none.
   */
  audioMessage?(chunk: { pcm: Uint8Array; sampleRate: number }): string;
  /**
   * #1043 (listening): a message that came up the bot's audio socket, read as one participant's 16-bit mono PCM, with
   * the participant's reference (as in `presence` and `speech`) and the meeting's time; null for anything else.
   */
  readAudioMessage?(raw: string): ParticipantAudio | null;
  /** Plays an mp3 in the meeting, as the bot's voice. */
  playAudio(botRef: string, mp3: Uint8Array): Promise<void>;
  /** Writes in the meeting's chat, as the bot. */
  sendChat(botRef: string, text: string): Promise<void>;
  /**
   * Verifies and translates a webhook: null when its signature does not hold, which the caller answers without
   * reading anything.
   */
  readWebhook(rawBody: string, headers: { signature: string | null }): MeetingBotEvent | null;
};

export class MeetingBotError extends Error {
  readonly operation: "join" | "leave" | "play_audio" | "send_chat" | "forget" | "state";
  readonly status: number | null;
  constructor(operation: MeetingBotError["operation"], status: number | null) {
    super(`The meeting bot failed to ${operation}${status === null ? "" : ` (status ${status})`}`);
    this.name = "MeetingBotError";
    this.operation = operation;
    this.status = status;
  }
}
