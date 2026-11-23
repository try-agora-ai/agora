import {
  type SpeechTranscriber,
  SpeechTranscriberError,
  type TranscriptionSession,
} from "../ports/speech-transcriber.ts";

/**
 * #1043 (listening): the transcriber faked: each commit hears the next scripted text; it keeps what each session got,
 * and fails loudly on an unscripted commit. `lose` drops a session's connection, as the vendor's socket closing does:
 * what it is given after is lost, and its commits fail.
 */
export class FakeSpeechTranscriber implements SpeechTranscriber {
  readonly model = "fake-transcribe";
  /** Each session opened, with the bytes appended and the commits made. */
  readonly sessions: Array<{ appendedBytes: number; commits: number; closed: boolean; lost: boolean }> = [];
  private readonly texts: string[] = [];

  willHear(...texts: string[]): this {
    this.texts.push(...texts);
    return this;
  }

  async open(): Promise<TranscriptionSession> {
    const session = { appendedBytes: 0, commits: 0, closed: false, lost: false };
    this.sessions.push(session);
    return {
      append: (pcm) => {
        if (!session.lost) session.appendedBytes += pcm.length;
      },
      commit: async () => {
        if (session.lost) throw new SpeechTranscriberError(null);
        session.commits += 1;
        const text = this.texts.shift();
        if (text === undefined) throw new Error("FakeSpeechTranscriber: unscripted commit");
        return text;
      },
      close: () => {
        session.closed = true;
      },
      isOpen: () => !session.lost && !session.closed,
    };
  }

  lose(index: number): void {
    const session = this.sessions[index];
    if (session === undefined) throw new Error(`FakeSpeechTranscriber: no session ${index}`);
    session.lost = true;
  }
}
