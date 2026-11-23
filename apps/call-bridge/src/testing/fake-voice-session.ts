import type { SpeechToSpeech, VoiceSession, VoiceSessionEvents } from "../ports/voice-session.ts";
import { VoiceSessionError } from "../ports/voice-session.ts";

type Session = {
  agentName: string;
  voice: string;
  events: VoiceSessionEvents;
  heardBytes: number;
  answered: Array<{ delegationId: string; text: string }>;
  refused: string[];
  closed: boolean;
};

/**
 * #1218: the agents' speech-to-speech voice faked. The test plays the model: `delegate` is the model taking what it
 * heard for work, `talk` is its voice. An answered delegation is said at once, as one chunk of 100 ms of PCM at 24 kHz.
 * Each session keeps what it heard, answered and turned down.
 */
export class FakeSpeechToSpeech implements SpeechToSpeech {
  readonly model = "fake-live";
  readonly voices = ["live-first", "live-second"];
  readonly sessions: Session[] = [];
  refuseOpen = false;
  /** The next answer loses its session instead of being said, as a vendor connection that drops. */
  loseOnAnswer = false;

  async open(options: { agentName: string; voice: string; events: VoiceSessionEvents }): Promise<VoiceSession> {
    if (this.refuseOpen) throw new VoiceSessionError();
    const session: Session = {
      ...options,
      heardBytes: 0,
      answered: [],
      refused: [],
      closed: false,
    };
    this.sessions.push(session);
    return {
      hear: (pcm) => {
        session.heardBytes += pcm.length;
      },
      answer: (delegationId, text) => {
        session.answered.push({ delegationId, text });
        if (this.loseOnAnswer) {
          this.loseOnAnswer = false;
          setTimeout(() => session.events.lost(new VoiceSessionError("SESSION_CLOSED")), 1);
          return;
        }
        setTimeout(() => session.events.audio({ pcm: new Uint8Array(4_800), sampleRate: 24_000 }), 1);
      },
      refuse: (delegationId) => {
        session.refused.push(delegationId);
      },
      close: () => {
        session.closed = true;
      },
    };
  }

  /** The session of the agent named `agentName`, the latest one opened. */
  of(agentName: string): Session {
    const found = this.sessions.findLast((one) => one.agentName === agentName);
    if (found === undefined) throw new Error(`FakeSpeechToSpeech: no session of ${agentName}`);
    return found;
  }

  delegate(agentName: string, delegationId: string): void {
    this.of(agentName).events.delegated(delegationId);
  }

  /** The model of `agentName` says something on its own (a confirmation, or anything else). */
  talk(agentName: string, ms = 100): void {
    this.of(agentName).events.audio({ pcm: new Uint8Array(48 * ms), sampleRate: 24_000 });
  }
}
