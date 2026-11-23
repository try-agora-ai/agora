import type { Pcm } from "../../ports/audio.ts";

// #1243: the audio crosses between the gateway and the meeting's page as base64 text, the only form Playwright carries
// both ways: 16-bit little-endian mono samples.

export function pcmToBase64(audio: Pcm): string {
  const bytes = Buffer.alloc(audio.samples.length * 2);
  for (let i = 0; i < audio.samples.length; i += 1) bytes.writeInt16LE(audio.samples[i] ?? 0, i * 2);
  return bytes.toString("base64");
}

export function pcmFromBase64(base64: string, sampleRate: number): Pcm {
  const bytes = Buffer.from(base64, "base64");
  const samples = new Int16Array(Math.floor(bytes.length / 2));
  for (let i = 0; i < samples.length; i += 1) samples[i] = bytes.readInt16LE(i * 2);
  return { samples, sampleRate };
}
