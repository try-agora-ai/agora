// #1043 (listening): where a participant's turn starts and ends, in their own 16-bit mono PCM, by energy alone: no
// model, no dependency. A frame of 20 ms is speech when its RMS passes a fixed floor; a turn starts after 60 ms of
// speech (a click or a cough does not), carrying the 200 ms before it (the first syllable's onset), and ends after
// `silenceMs` without speech, or at 15 s, so a monologue or a loud room is still committed. Meet suppresses steady
// noise before it reaches the bot; a noise loud enough to pass the floor makes a turn whose transcript is empty, and
// an empty transcript writes nothing.

export type VoiceEvent =
  /** A turn began: the audio from a little before it, up to now. */
  | { kind: "start"; pcm: Uint8Array; atMs: number }
  /** More audio of the turn under way. */
  | { kind: "audio"; pcm: Uint8Array; atMs: number }
  /** The turn ended: commit it. */
  | { kind: "end"; atMs: number };

type Options = {
  sampleRate: number;
  /** Silence that ends a turn. */
  silenceMs: number;
  /** RMS, on the 16-bit scale, above which a frame is speech. */
  floor?: number;
};

const FRAME_MS = 20;
const START_FRAMES = 3;
const PREROLL_FRAMES = 10;
const MAX_TURN_MS = 15_000;
const DEFAULT_FLOOR = 300;

function rms(frame: Uint8Array): number {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  let sum = 0;
  const samples = frame.byteLength / 2;
  for (let i = 0; i < samples; i += 1) {
    const value = view.getInt16(i * 2, true);
    sum += value * value;
  }
  return Math.sqrt(sum / samples);
}

const concat = (frames: Uint8Array[]) => new Uint8Array(Buffer.concat(frames));

/** One participant's audio, frame by frame. `atMs` counts from the first byte pushed, by the audio itself. */
export class VoiceActivity {
  private readonly frameBytes: number;
  private readonly silenceFrames: number;
  private readonly maxTurnFrames: number;
  private readonly floor: number;
  private pending = new Uint8Array(0);
  private frames = 0;
  /** Idle: the frames kept for the next turn's onset, and the speech frames that may start it. */
  private preroll: Uint8Array[] = [];
  private candidate: Uint8Array[] = [];
  /** In a turn: since when (in frames), and how many silent frames in a row. */
  private turnStart: number | null = null;
  private silent = 0;

  constructor(options: Options) {
    const frameSamples = (options.sampleRate * FRAME_MS) / 1000;
    // A frame of no samples, or of a fraction of one, would never be consumed: push() would spin on its buffer.
    if (!Number.isInteger(frameSamples) || frameSamples <= 0) {
      throw new RangeError("The sample rate does not make whole 20 ms frames");
    }
    this.frameBytes = frameSamples * 2;
    this.silenceFrames = Math.ceil(options.silenceMs / FRAME_MS);
    this.maxTurnFrames = MAX_TURN_MS / FRAME_MS;
    this.floor = options.floor ?? DEFAULT_FLOOR;
  }

  push(pcm: Uint8Array): VoiceEvent[] {
    const events: VoiceEvent[] = [];
    let buffer = this.pending.length === 0 ? pcm : concat([this.pending, pcm]);
    while (buffer.length >= this.frameBytes) {
      const frame = buffer.subarray(0, this.frameBytes);
      buffer = buffer.subarray(this.frameBytes);
      this.frames += 1;
      const event = this.frame(new Uint8Array(frame), rms(frame) > this.floor);
      if (event !== null) events.push(...event);
    }
    this.pending = new Uint8Array(buffer);
    return events;
  }

  private frame(frame: Uint8Array, speech: boolean): VoiceEvent[] | null {
    const atMs = this.frames * FRAME_MS;
    if (this.turnStart === null) {
      if (!speech) {
        this.preroll.push(...this.candidate, frame);
        this.candidate = [];
        this.preroll = this.preroll.slice(-PREROLL_FRAMES);
        return null;
      }
      this.candidate.push(frame);
      if (this.candidate.length < START_FRAMES) return null;
      this.turnStart = this.frames - START_FRAMES;
      this.silent = 0;
      const pcm = concat([...this.preroll, ...this.candidate]);
      this.preroll = [];
      this.candidate = [];
      return [{ kind: "start", pcm, atMs }];
    }
    this.silent = speech ? 0 : this.silent + 1;
    const events: VoiceEvent[] = [{ kind: "audio", pcm: frame, atMs }];
    if (this.silent >= this.silenceFrames || this.frames - this.turnStart >= this.maxTurnFrames) {
      // The audio of this turn was all sent: nothing of it is kept for the next one's onset.
      this.turnStart = null;
      events.push({ kind: "end", atMs });
    }
    return events;
  }
}
