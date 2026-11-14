import type { SpeechTranscriber, TranscriptionSession } from "../../ports/speech-transcriber.ts";

/**
 * #1043 (listening): the transcriber faked: each commit hears the next scripted text; it keeps what each session got,
 * and fails loudly on an unscripted commit.
 */
export class FakeSpeechTranscriber implements SpeechTranscriber {
  readonly model = "fake-transcribe";
  /** Each session opened, with the bytes appended and the commits made. */
  readonly sessions: Array<{ appendedBytes: number; commits: number; closed: boolean; lose: () => void }> = [];
  private readonly texts: string[] = [];

  willHear(...texts: string[]): this {
    this.texts.push(...texts);
    return this;
  }

  async open(options: { onLost?: () => void } = {}): Promise<TranscriptionSession> {
    let lost = false;
    const session = {
      appendedBytes: 0,
      commits: 0,
      closed: false,
      /** The provider drops the session, as a socket that closes on its own. */
      lose: () => {
        lost = true;
        options.onLost?.();
      },
    };
    this.sessions.push(session);
    return {
      append: (pcm) => {
        if (!lost) session.appendedBytes += pcm.length;
      },
      commit: async () => {
        if (lost) throw new Error("FakeSpeechTranscriber: the session was lost");
        session.commits += 1;
        const text = this.texts.shift();
        if (text === undefined) throw new Error("FakeSpeechTranscriber: unscripted commit");
        return text;
      },
      close: () => {
        session.closed = true;
      },
    };
  }
}
