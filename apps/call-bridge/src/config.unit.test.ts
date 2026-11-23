import { expect, it } from "vitest";
import { loadConfig } from "./config.ts";

const valid = {
  CALL_BRIDGE_API_URL: "http://api.railway.internal:3000",
  CALL_BRIDGE_TOKEN: "a-call-bridge-token-of-32-chars-at-least",
  OPENAI_API_KEY: "sk-test",
};

// fails if: the bridge starts without the API, its token or the transcription key, or reads the languages wrong
it("reads the API, the bridge's token and the transcription, with defaults for the rest", () => {
  expect(loadConfig(valid)).toEqual({
    api: { url: "http://api.railway.internal:3000", token: valid.CALL_BRIDGE_TOKEN },
    transcription: { apiKey: "sk-test", model: "gpt-live-transcribe", languages: ["pt", "en"] },
    pollMs: 2_000,
    logLevel: "info",
  });
  expect(loadConfig({ ...valid, CALL_LANGUAGES: "pt" }).transcription.languages).toEqual(["pt"]);
  for (const name of Object.keys(valid)) {
    expect(() => loadConfig({ ...valid, [name]: "" })).toThrow(`${name} is required`);
  }
  expect(() => loadConfig({ ...valid, CALL_BRIDGE_TOKEN: "short" })).toThrow("CALL_BRIDGE_TOKEN is invalid");
  expect(() => loadConfig({ ...valid, CALL_LANGUAGES: "portuguese" })).toThrow("CALL_LANGUAGES is invalid");
});
