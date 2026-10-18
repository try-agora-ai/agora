import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const smoke = readFileSync(new URL("./smoke-images.sh", import.meta.url), "utf8");

/** Each `docker rm` command of the script, with its continuation lines joined. */
const removals = smoke
  .replace(/\\\n\s*/g, " ")
  .split("\n")
  .flatMap((line) => line.match(/docker rm\b[^;|&]*/g) ?? []);

const removesVolumes = (command) => /\s(-[a-z]*v[a-z]*|--volumes)(\s|$)/.test(command);

// fails if: a container is removed without its anonymous volumes, and every run leaves the Postgres data volume behind
test("the image smoke removes its containers together with their anonymous volumes", () => {
  assert.ok(removals.length > 0, "the smoke removes no container");
  assert.deepEqual(
    removals.filter((command) => !removesVolumes(command)),
    [],
  );
});
