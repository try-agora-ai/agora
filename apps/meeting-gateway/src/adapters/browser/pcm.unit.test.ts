import { expect, it } from "vitest";
import { pcmFromBase64, pcmToBase64 } from "./pcm.ts";

// fails if: a sample changes on its way to the page and back, the sign or the byte order above all
it("carries the samples to base64 and back unchanged, little-endian", () => {
  const audio = { samples: Int16Array.from([0, 1, -1, 32767, -32768]), sampleRate: 48_000 };

  const base64 = pcmToBase64(audio);

  expect(base64).toBe("AAABAP///38AgA==");
  expect(pcmFromBase64(base64, 48_000)).toEqual(audio);
});
