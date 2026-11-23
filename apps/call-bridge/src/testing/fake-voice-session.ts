import type { SpeechToSpeech, VoiceSession, VoiceSessionEvents } from "../ports/voice-session.ts";
import { VoiceSessionError } from "../ports/voice-session.ts";
import { silence, tone } from "./bridge-scene.ts";

type Session = {
  agentName: string;
  voice: string;
  events: VoiceSessionEvents;
  heardBytes: number;
  answered: Array<{ delegationId: string; text: string }>;
  refused: string[];
  closed: boolean;
  streaming: boolean;
};

/**
 * #1218: the agents' speech-to-speech voice faked. The test plays the model: `delegate` is the model taking what it
 * heard for work, `talk` is its voice. An answered delegation is said at once, as one chunk of 100 ms of voice at 24 kHz.
 * Each session keeps what it heard, answered and turned down. #1264: with `duplex`, a session streams silence after
 * what it says, without pause until it closes, as the vendor's full-duplex session does.
 */
export class FakeSpeechToSpeech implements SpeechToSpeech {
  readonly model = "fake-live";
  readonly voices = ["live-first", "live-second"];
  readonly sessions: Session[] = [];
  refuseOpen = false;
  /** The next answer loses its session instead of being said, as a vendor connection that drops. */
  loseOnAnswer = false;
  duplex = false;
  /** #1264: what an answered delegation says, chunk by chunk; 100 ms of voice unless a test sets it. */
  replyAudio: Uint8Array[] = [tone(100)];

  async open(options: { agentName: string; voice: string; events: VoiceSessionEvents }): Promise<VoiceSession> {
    if (this.refuseOpen) throw new VoiceSessionError();
    const session: Session = {
      ...options,
      heardBytes: 0,
      answered: [],
      refused: [],
      closed: false,
      streaming: false,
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
        // The reply's audio a chunk each 20 ms, then, with `duplex`, silence until the session closes.
        const reply = [...this.replyAudio];
        let silencing = false;
        const stream = setInterval(() => {
          const pcm = reply.shift();
          if (session.closed) clearInterval(stream);
          else if (pcm !== undefined) session.events.audio({ pcm, sampleRate: 24_000 });
          else if (!this.duplex || (session.streaming && !silencing)) clearInterval(stream);
          else {
            silencing = true;
            session.streaming = true;
            session.events.audio({ pcm: silence(20), sampleRate: 24_000 });
          }
        }, 20);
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
