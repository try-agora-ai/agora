import {
  type SpeechChunk,
  type SpeechSession,
  SpeechStreamError,
  type StreamingSpeech,
} from "../ports/speech-stream.ts";

/**
 * #1217: the agents' voice faked: each sentence comes out as one chunk of 100 ms of PCM at 24 kHz, and the sessions
 * keep the sentences they were asked to say. `fail` makes the next session fail its first sentence.
 */
export class FakeSpeechStream implements StreamingSpeech {
  readonly model = "fake-voice";
  readonly voices = ["first", "second"];
  readonly said: string[] = [];
  /** The voice of each session opened, in order. */
  readonly openedWith: string[] = [];
  opened = 0;
  private failNext = false;

  fail(): void {
    this.failNext = true;
  }

  async open({ voice }: { voice: string }): Promise<SpeechSession> {
    this.opened += 1;
    this.openedWith.push(voice);
    const fails = this.failNext;
    this.failNext = false;
    const said = this.said;
    return {
      async *say(sentences, { signal }): AsyncIterable<SpeechChunk> {
        for (const sentence of sentences) {
          if (fails || signal?.aborted) throw new SpeechStreamError();
          said.push(sentence);
          yield { pcm: new Uint8Array(4_800), sampleRate: 24_000 };
        }
      },
      close: () => undefined,
    };
  }
}
