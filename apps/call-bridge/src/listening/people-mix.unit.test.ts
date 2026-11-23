import { expect, it } from "vitest";
import { mixPeople } from "./people-mix.ts";

// #1218 (ADR-0139): the people's tracks mixed into the one stream an agent's speech-to-speech voice hears.

const FRAME = 960;

function pcmOf(samples: number[]): Uint8Array {
  const pcm = new Uint8Array(samples.length * 2);
  const view = new DataView(pcm.buffer);
  samples.forEach((value, i) => {
    view.setInt16(i * 2, value, true);
  });
  return pcm;
}
const constant = (value: number, frames = 1) => pcmOf(new Array((FRAME / 2) * frames).fill(value));
const samplesOf = (pcm: Uint8Array) => {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  return Array.from({ length: pcm.length / 2 }, (_, i) => view.getInt16(i * 2, true));
};

// fails if: one person's audio is held back or changed when nobody else talks, or comes out in pieces of the wrong size
it("passes one person's audio through, 20 ms at a time", () => {
  const out: Uint8Array[] = [];
  const mix = mixPeople((pcm) => out.push(pcm));
  mix.push("user_a", constant(100, 2));
  mix.push("user_a", constant(100).subarray(0, 100));

  expect(out.map((one) => one.length)).toEqual([FRAME, FRAME]);
  expect(new Set(samplesOf(out[0] ?? new Uint8Array())).size).toBe(1);
  expect(samplesOf(out[1] ?? new Uint8Array())[0]).toBe(100);
});

// fails if: two people talking at once are heard one after the other, or a loud sum wraps around instead of clipping
it("adds two people talking at once into the same frames, at the pace of real time, clipped to 16 bits", () => {
  const out: Uint8Array[] = [];
  const mix = mixPeople((pcm) => out.push(pcm));
  // Bob's tracks come in 10 ms pieces, Ada's in 20 ms ones: Ada sets the pace and Bob is added to her frames.
  mix.push("user_b", constant(1_000).subarray(0, FRAME / 2));
  mix.push("user_a", constant(2_000));
  mix.push("user_b", constant(30_000).subarray(0, FRAME / 2));
  mix.push("user_a", constant(30_000));

  expect(out).toHaveLength(2);
  const first = samplesOf(out[0] ?? new Uint8Array());
  expect([first[0], first.at(-1)]).toEqual([3_000, 2_000]);
  expect(samplesOf(out[1] ?? new Uint8Array())[0]).toBe(32_767);
});

// fails if: what a person who left had waiting is mixed into someone else's later audio
it("drops what a person who left had waiting", () => {
  const out: Uint8Array[] = [];
  const mix = mixPeople((pcm) => out.push(pcm));
  mix.push("user_b", constant(500).subarray(0, FRAME / 2));
  mix.push("user_b", constant(500).subarray(0, FRAME / 2));
  mix.push("user_b", constant(500).subarray(0, FRAME / 2));
  mix.gone("user_b");
  mix.push("user_a", constant(7));

  expect(samplesOf(out.at(-1) ?? new Uint8Array())[0]).toBe(7);
});
