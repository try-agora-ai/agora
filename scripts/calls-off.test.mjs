import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// #1070: calls are off for the launch. The meeting bot (Attendee) runs only when asked for (`bun run calls:up`).

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** The lines of one service of `compose.yaml`, up to the next service or section. */
function service(compose, name) {
  const lines = compose.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `compose.yaml has no service ${name}`);
  const end = lines.findIndex((line, i) => i > start && /^ {0,2}\S/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

// fails if: a service of the meeting bot comes up without its profile, or `dev` and `infra:up` bring it up
test("bun run dev and infra:up bring up nothing of the meeting bot", () => {
  const compose = read("compose.yaml");
  for (const name of ["attendee", "attendee-bots"]) {
    assert.match(service(compose, name), /^ {4}profiles: \[calls\]$/m, `${name} is outside the profile calls`);
  }
  const scripts = JSON.parse(read("package.json")).scripts;
  for (const text of [scripts.dev, scripts["infra:up"], read("scripts/dev.mjs")]) {
    assert.doesNotMatch(text, /attendee|calls:up|profile", "calls|--profile calls/);
  }
});
