// #1218 (ADR-0139): the people of a call, mixed into one stream for the agents' speech-to-speech voices, which hear a
// single input. Each person's track comes apart, at the same rate and in real time. One person sets the pace (#1219):
// only their complete frames go out, with the others' audio waiting, up to a frame, added to them, so two people talking
// at once are heard at once, never one after the other. Before, any person's complete frame went out, and two tracks in
// 10 ms pieces came out at ~1.33x real time, past the 1.2x the vendor takes before it ends the session.

/** 20 ms of 16-bit mono PCM at 24 kHz. */
const FRAME_BYTES = (24_000 * 2 * 20) / 1000;
/**
 * #1219: someone else with this much waiting means the one who set the pace stopped sending (muted, or gone without a
 * word): they set it from then on. Three frames, 60 ms, well above the media server's jitter between two tracks.
 */
const STALLED_BYTES = FRAME_BYTES * 3;

export type PeopleMix = {
  /** A piece of `identity`'s track, 16-bit mono PCM at 24 kHz. */
  push(identity: string, pcm: Uint8Array): void;
  /** `identity` left or stopped publishing: what they had waiting is dropped. */
  gone(identity: string): void;
};

export function mixPeople(out: (pcm: Uint8Array) => void): PeopleMix {
  const waiting = new Map<string, Uint8Array>();
  /** #1219: whose complete frames go out. */
  let pace: string | null = null;

  /** Up to a frame of `identity`'s audio, at least `least` bytes; null when less is waiting. */
  const take = (identity: string, least: number): Uint8Array | null => {
    const buffer = waiting.get(identity);
    if (buffer === undefined || buffer.length < least || buffer.length === 0) return null;
    waiting.set(identity, buffer.subarray(Math.min(FRAME_BYTES, buffer.length)));
    return buffer.subarray(0, FRAME_BYTES);
  };

  return {
    push(identity, pcm) {
      const before = waiting.get(identity);
      if (before === undefined || before.length === 0) waiting.set(identity, pcm);
      else {
        const joined = new Uint8Array(before.length + pcm.length);
        joined.set(before);
        joined.set(pcm, before.length);
        waiting.set(identity, joined);
      }
      const mine = waiting.get(identity)?.length ?? 0;
      if (pace === null && mine >= FRAME_BYTES) pace = identity;
      if (pace !== identity && mine >= STALLED_BYTES) pace = identity;
      if (pace !== identity) return;
      for (let frame = take(identity, FRAME_BYTES); frame !== null; frame = take(identity, FRAME_BYTES)) {
        const mixed = new Int32Array(FRAME_BYTES / 2);
        const add = (bytes: Uint8Array) => {
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          for (let i = 0; i < bytes.length / 2; i += 1) mixed[i] = (mixed[i] ?? 0) + view.getInt16(i * 2, true);
        };
        add(frame);
        for (const other of waiting.keys()) {
          if (other === identity) continue;
          const theirs = take(other, 1);
          if (theirs !== null) add(theirs);
        }
        const pcmOut = new Uint8Array(FRAME_BYTES);
        const view = new DataView(pcmOut.buffer);
        for (let i = 0; i < mixed.length; i += 1) {
          view.setInt16(i * 2, Math.max(-32_768, Math.min(32_767, mixed[i] ?? 0)), true);
        }
        out(pcmOut);
      }
    },
    gone(identity) {
      waiting.delete(identity);
      if (pace === identity) pace = null;
    },
  };
}
