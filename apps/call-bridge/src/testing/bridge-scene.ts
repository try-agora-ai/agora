import { toPublicId } from "@agora/contracts";
import { createJsonLogger, type LogRecord } from "@agora/domain/logger";
import { createBridge } from "../bridge.ts";
import { FakeAgoraApi } from "./fake-agora-api.ts";
import { FakeMediaRoom } from "./fake-media-room.ts";
import { FakeSpeechStream } from "./fake-speech-stream.ts";
import { FakeSpeechTranscriber } from "./fake-speech-transcriber.ts";
import type { FakeSpeechToSpeech } from "./fake-voice-session.ts";

// #1216, #1217: a call's voice bridge against fakes of the API, the media server, the transcriber and the voice, and
// the audio the tests speak in it.

export const RATE = 24_000;
export const CALL = toPublicId("call", "019a0000-0000-7000-8000-0000000000ca");
export const ADA = toPublicId("user", "019a0000-0000-7000-8000-0000000000ad");
export const BOB = toPublicId("user", "019a0000-0000-7000-8000-0000000000bb");
export const ATLAS = { agentId: toPublicId("agent", "019a0000-0000-7000-8000-0000000000a7"), name: "Atlas" };
export const NOVA = { agentId: toPublicId("agent", "019a0000-0000-7000-8000-00000000000b"), name: "Nova" };

/** `ms` of a 440 Hz tone, loud enough to be speech, or of silence. */
export function tone(ms: number, amplitude = 6_000): Uint8Array {
  const samples = Math.round((RATE * ms) / 1000);
  const pcm = new Uint8Array(samples * 2);
  const view = new DataView(pcm.buffer);
  for (let i = 0; i < samples; i += 1) {
    view.setInt16(i * 2, Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / RATE)), true);
  }
  return pcm;
}
export const silence = (ms: number) => tone(ms, 0);

/** #1218: with `voice`, the agents' speech-to-speech voice is on. */
export function bridgeWith(
  transcriber = new FakeSpeechTranscriber(),
  voice: FakeSpeechToSpeech | null = null,
  acknowledge = false,
) {
  const api = new FakeAgoraApi();
  const media = new FakeMediaRoom();
  const records: LogRecord[] = [];
  let now = 1_000_000;
  const speech = new FakeSpeechStream();
  const bridge = createBridge({
    api,
    media,
    transcriber,
    speech,
    voice,
    acknowledge,
    logger: createJsonLogger({ write: () => undefined, forward: (record) => records.push(record) }),
    now: () => now,
  });
  return {
    api,
    media,
    transcriber,
    speech,
    bridge,
    records,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

/** Lets the sessions started by a reconcile take their steps (joining is asynchronous). */
export const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
