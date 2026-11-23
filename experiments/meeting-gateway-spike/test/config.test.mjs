import assert from "node:assert/strict";
import test from "node:test";
import { readOptions } from "../src/config.mjs";

const meet = "https://meet.google.com/abc-defg-hij";
const env = { OPENAI_API_KEY: "test-key" };

test("a local profile can be prepared without an OpenAI key", () => {
  assert.equal(readOptions(["profile"], {}).command, "profile");
});

test("a live run requires credentials and an exact Meet room", () => {
  assert.throws(() => readOptions(["join", meet], {}), /OPENAI_API_KEY/);
  for (const url of [
    "https://meet.google.com.evil.test/abc-defg-hij",
    "https://meet.google.com/new",
    "http://meet.google.com/abc-defg-hij",
  ]) {
    assert.throws(() => readOptions(["join", url], env), /link direto/);
  }
});

test("voice defaults are PT-BR, account identity, and optional transcript logging", () => {
  const config = readOptions(["join", `${meet}?pli=1`], env);
  assert.equal(config.meetUrl, meet);
  assert.equal(config.identity, "account");
  assert.equal(config.transcribe, false);
  assert.equal(config.language, "pt");
  assert.equal(readOptions(["join", meet, "--transcribe"], env).transcribe, true);
});

test("the meeting browser stays minimized unless debugging is requested", () => {
  assert.equal(readOptions(["join", meet, "--guest"], env).showBrowser, false);
  assert.equal(readOptions(["join", meet, "--show-browser"], env).showBrowser, true);
});

test("a call expects one person by default and can explicitly accept two", () => {
  assert.equal(readOptions(["join", meet], env).expectedParticipants, 1);
  assert.equal(readOptions(["join", meet, "--participants", "2"], env).expectedParticipants, 2);
  assert.throws(() => readOptions(["join", meet, "--participants", "3"], env), /--participants/);
});

test("separate reasoning with Realtime Mini is the default and supports model overrides", () => {
  const config = readOptions(["join", meet], env);
  assert.equal(config.textBrain, true);
  assert.equal(config.textModel, "gpt-6-luna");
  assert.equal(config.model, "gpt-realtime-2.1-mini");
  assert.equal(config.voice, "marin");
  assert.equal(readOptions(["join", meet, "--text-brain"], env).textBrain, true);
  assert.equal(
    readOptions(["join", meet], {
      ...env,
      OPENAI_TEXT_MODEL: "gpt-6.2-sol",
    }).textModel,
    "gpt-6.2-sol",
  );
});

test("direct voice is an explicit alternative with its own default model", () => {
  const options = ["join", meet, "--direct-voice"];
  const config = readOptions(options, env);
  assert.equal(config.textBrain, false);
  assert.equal(config.model, "gpt-realtime-2.1");
  assert.equal(
    readOptions(options, { ...env, OPENAI_REALTIME_MODEL: "gpt-realtime-2.1-mini" }).model,
    "gpt-realtime-2.1-mini",
  );
  assert.throws(() => readOptions([...options, "--text-brain"], env), /--direct-voice/);
});

test("the text brain accepts an explicit low-latency reasoning effort", () => {
  const options = ["join", meet];
  assert.equal(readOptions(options, { ...env, OPENAI_TEXT_REASONING_EFFORT: "none" }).textEffort, "none");
  assert.throws(
    () => readOptions(options, { ...env, OPENAI_TEXT_REASONING_EFFORT: "fast" }),
    /OPENAI_TEXT_REASONING_EFFORT/,
  );
});
