import { expect, it } from "vitest";
import { loadConfig } from "./config.ts";

const valid = {
  CALL_BRIDGE_API_URL: "http://api.railway.internal:3000",
  CALL_BRIDGE_TOKEN: "a-call-bridge-token-of-32-chars-at-least",
  OPENAI_API_KEY: "sk-test",
};

// fails if: the bridge starts without the API, its token or the transcription key, or reads the languages or the voices wrong
it("reads the API, the bridge's token and the transcription, with defaults for the rest", () => {
  expect(loadConfig(valid)).toEqual({
    api: { url: "http://api.railway.internal:3000", token: valid.CALL_BRIDGE_TOKEN },
    transcription: { apiKey: "sk-test", model: "gpt-live-transcribe", languages: ["pt", "en"] },
    speech: { apiKey: "sk-test", model: "gpt-realtime-2.1-mini", voices: ["marin", "cedar"] },
    voiceSession: null,
    pollMs: 2_000,
    logLevel: "info",
  });
  expect(loadConfig({ ...valid, CALL_LANGUAGES: "pt" }).transcription.languages).toEqual(["pt"]);
  for (const name of Object.keys(valid)) {
    expect(() => loadConfig({ ...valid, [name]: "" })).toThrow(`${name} is required`);
  }
  expect(() => loadConfig({ ...valid, CALL_BRIDGE_TOKEN: "short" })).toThrow("CALL_BRIDGE_TOKEN is invalid");
  expect(() => loadConfig({ ...valid, CALL_LANGUAGES: "portuguese" })).toThrow("CALL_LANGUAGES is invalid");
  // #1217: each agent of a call in a voice of its own.
  expect(loadConfig({ ...valid, CALL_SPEECH_VOICES: "ash" }).speech.voices).toEqual(["ash"]);
  expect(() => loadConfig({ ...valid, CALL_SPEECH_VOICES: "ash, sage" })).toThrow("CALL_SPEECH_VOICES is invalid");
});

// fails if: the speech-to-speech voice is on without being asked for, or is read wrong when it is
it("turns the agents' speech-to-speech voice on only with CALL_VOICE_SESSION=on", () => {
  expect(loadConfig({ ...valid, CALL_VOICE_SESSION: "off" }).voiceSession).toBeNull();
  expect(
    loadConfig({ ...valid, CALL_VOICE_SESSION: "on", CALL_VOICE_SESSION_ACK_DELAY_MS: "800" }).voiceSession,
  ).toEqual({
    apiKey: "sk-test",
    model: "gpt-live-1",
    voices: ["marin", "cedar"],
    acknowledgementDelayMs: 800,
    acknowledge: false,
  });
  expect(
    loadConfig({ ...valid, CALL_VOICE_SESSION: "on", CALL_VOICE_SESSION_ACKNOWLEDGE: "on" }).voiceSession?.acknowledge,
  ).toBe(true);
  expect(() => loadConfig({ ...valid, CALL_VOICE_SESSION: "yes" })).toThrow("CALL_VOICE_SESSION is invalid");
});
