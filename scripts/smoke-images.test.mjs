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

/** The line that names every container, network and image tag of one run. */
const idLine = smoke.split("\n").find((line) => /^id=/.test(line));

// fails if: the run is named after its PID, which is the same in every sandbox (3), so two smokes at once use the
// same containers and one's cleanup removes the other's (#335)
test("the image smoke names its run by a random id, not by its PID", () => {
  assert.ok(idLine, "the smoke has no id line");
  assert.doesNotMatch(idLine, /\$\$|BASHPID/);
  assert.match(idLine, /\/dev\/urandom/);
});
