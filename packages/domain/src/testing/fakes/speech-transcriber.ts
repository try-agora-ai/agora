import type { SpeechTranscriber, TranscriptionSession } from "../../ports/speech-transcriber.ts";

/**
 * #1043 (listening): the transcriber faked: each commit hears the next scripted text; it keeps what each session got,
 * and fails loudly on an unscripted commit.
 */
export class FakeSpeechTranscriber implements SpeechTranscriber {
  readonly model = "fake-transcribe";
  /** Each session opened, with the bytes appended and the commits made. */
  readonly sessions: Array<{ appendedBytes: number; commits: number; closed: boolean }> = [];
  private readonly texts: string[] = [];

  willHear(...texts: string[]): this {
    this.texts.push(...texts);
    return this;
  }

  async open(): Promise<TranscriptionSession> {
    const session = { appendedBytes: 0, commits: 0, closed: false };
    this.sessions.push(session);
    return {
      append: (pcm) => {
        session.appendedBytes += pcm.length;
      },
      commit: async () => {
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
