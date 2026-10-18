import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkCoreSchemas, SCHEMA_FILE, SOURCES, ZOD_FILE } from "./core-schemas.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const committed = () => ({
  sources: Object.fromEntries(SOURCES.map((path) => [path, read(path)])),
  schemaText: read(SCHEMA_FILE),
  zodText: read(ZOD_FILE),
});

// fails if: the committed files are reported as stale, so the check can only ever fail
test("the committed schemas match the Rust types they were made from", () => {
  assert.deepEqual(checkCoreSchemas(committed()), []);
});

// fails if: a Rust type changes and `bun run verify` still passes with the old schemas
test("a change in the Rust contract without generating again fails the check", () => {
  const files = committed();
  const contract = files.sources[SOURCES[0]].replace("pub top_k: u32,", "pub top_k: u32,\n    pub cursor: String,");
  assert.notEqual(contract, files.sources[SOURCES[0]]);

  const problems = checkCoreSchemas({ ...files, sources: { ...files.sources, [SOURCES[0]]: contract } });

  assert.equal(problems.length, 1);
  assert.match(problems[0], /was made from other versions of rust\/crates\/core\/src\/contract\.rs/);
});

// fails if: the generated Zod file can be edited by hand without the check noticing
test("a hand edit of the generated Zod file fails the check", () => {
  const files = committed();
  const edited = files.zodText.replace("z.number().int().gte(1).lte(100)", "z.number().int()");
  assert.notEqual(edited, files.zodText);

  const problems = checkCoreSchemas({ ...files, zodText: edited });

  assert.equal(problems.length, 1);
  assert.match(problems[0], /core\.generated\.ts is not what/);
});
