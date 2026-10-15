import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");

// fails if: a variable is declared twice, so a value edited in the first line is silently replaced by the second
test(".env.example declares each variable once", () => {
  const names = example
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.slice(0, line.indexOf("=")));
  const repeated = names.filter((name, index) => names.indexOf(name) !== index);

  assert.deepEqual(repeated, []);
});
