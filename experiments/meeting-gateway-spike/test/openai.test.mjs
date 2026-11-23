import assert from "node:assert/strict";
import test from "node:test";
import { exchangeOffer, voiceSession } from "../src/openai.mjs";

const config = { model: "gpt-realtime-2.1", voice: "marin", language: "pt", name: "Agora", vadSilence: 450 };

test("VAD generates voice and interrupts without waiting for transcription", () => {
  const payload = voiceSession(config);
  assert.equal(payload.type, "realtime");
  assert.deepEqual(payload.output_modalities, ["audio"]);
  assert.equal(payload.audio.input.turn_detection.create_response, true);
  assert.equal(payload.audio.input.turn_detection.interrupt_response, true);
  assert.equal(payload.audio.input.transcription, undefined);
  const transcribing = voiceSession({ ...config, transcribe: true });
  assert.deepEqual(transcribing.audio.input.transcription, { model: "gpt-transcribe", language: "pt" });
  assert.deepEqual(transcribing.audio.input.turn_detection, payload.audio.input.turn_detection);
});

test("the separate text model owns replies when text-brain mode is selected", () => {
  const payload = voiceSession({ ...config, textBrain: true });
  assert.equal(payload.audio.input.turn_detection.create_response, false);
  assert.deepEqual(payload.audio.input.transcription, { model: "gpt-transcribe", language: "pt" });
});

test("SDP exchange uses multipart form and a Node-only bearer credential", async () => {
  const result = await exchangeOffer("v=0\r\no=offer\r\n", {
    apiKey: "an-api-key",
    session: voiceSession(config),
    fetcher: async (url, init) => {
      assert.equal(url, "https://api.openai.com/v1/realtime/calls");
      assert.equal(init.headers.Authorization, "Bearer an-api-key");
      assert.equal(init.body.get("sdp"), "v=0\r\no=offer\r\n");
      assert.equal(JSON.parse(init.body.get("session")).model, config.model);
      return new Response("v=0\r\no=answer\r\n", { status: 201 });
    },
  });
  assert.match(result, /^v=0/);
});

test("rejects an invalid answer and omits the provider response body from errors", async () => {
  const options = { apiKey: "an-api-key", session: {} };
  await assert.rejects(exchangeOffer("v=0\n", { ...options, fetcher: async () => new Response("HTML") }), /SDP/);
  await assert.rejects(
    exchangeOffer("v=0\n", {
      ...options,
      fetcher: async () => new Response("sensitive provider details", { status: 401 }),
    }),
    (error) => /401/.test(error.message) && !error.message.includes("sensitive"),
  );
});
