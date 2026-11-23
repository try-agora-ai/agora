import {
  type SpeechTranscriber,
  SpeechTranscriberError,
  type TranscriptionSession,
} from "../ports/speech-transcriber.ts";

type FakeSession = {
  appendedBytes: number;
  commits: number;
  closed: boolean;
  lost: boolean;
  failure: SpeechTranscriberError | null;
  /** The names the session was opened with. */
  vocabulary: readonly string[];
};

/**
 * #1043 (listening): the transcriber faked: each commit hears the next scripted text; it keeps what each session got,
 * and fails loudly on an unscripted commit. `lose` drops a session's connection, as the vendor's socket closing does, with the vendor's code:
 * what it is given after is lost, and its commits fail.
 */
export class FakeSpeechTranscriber implements SpeechTranscriber {
  readonly model = "fake-transcribe";
  /** Each session opened, with the bytes appended and the commits made. */
  readonly sessions: FakeSession[] = [];
  private readonly texts: Array<string | Promise<string>> = [];
  private readonly held: Array<(text: string) => void> = [];

  willHear(...texts: string[]): this {
    this.texts.push(...texts);
    return this;
  }

  /** #1219: the next commit's text comes only when the test calls `release`, as a slow transcription does. */
  willHearLater(): this {
    const text = Promise.withResolvers<string>();
    this.texts.push(text.promise);
    this.held.push(text.resolve);
    return this;
  }

  /** Gives the oldest commit held by `willHearLater` its text. */
  release(text: string): void {
    const resolve = this.held.shift();
    if (resolve === undefined) throw new Error("FakeSpeechTranscriber: no commit held");
    resolve(text);
  }

  /** #1267: opens refused, each with the vendor's code, before the next one opens. */
  private readonly refusals: Array<string | undefined> = [];
  /** #1267: how many opens were tried, refused or not. */
  opens = 0;

  /** #1267: the next `times` opens are refused with `code`, as a wrong key or a dropped line refuses them. */
  refuse(times: number, code?: string): this {
    for (let i = 0; i < times; i += 1) this.refusals.push(code);
    return this;
  }

  async open(options: { vocabulary?: readonly string[] } = {}): Promise<TranscriptionSession> {
    this.opens += 1;
    if (this.refusals.length > 0) throw new SpeechTranscriberError(null, this.refusals.shift());
    const session: FakeSession = {
      appendedBytes: 0,
      commits: 0,
      closed: false,
      lost: false,
      failure: null,
      vocabulary: options.vocabulary ?? [],
    };
    this.sessions.push(session);
    return {
      append: (pcm) => {
        if (!session.lost) session.appendedBytes += pcm.length;
      },
      commit: async () => {
        if (session.lost) throw session.failure ?? new SpeechTranscriberError(null);
        session.commits += 1;
        const text = this.texts.shift();
        if (text === undefined) throw new Error("FakeSpeechTranscriber: unscripted commit");
        return text;
      },
      close: () => {
        session.closed = true;
      },
      isOpen: () => !session.lost && !session.closed,
      failure: () => session.failure,
    };
  }

  lose(index: number, code?: string): void {
    const session = this.sessions[index];
    if (session === undefined) throw new Error(`FakeSpeechTranscriber: no session ${index}`);
    session.lost = true;
    session.failure = new SpeechTranscriberError(null, code);
  }
}
