import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const spikePen = fileURLToPath(new URL("../design/spike-pen/", import.meta.url));
const families = join(spikePen, "lib");
const library = JSON.parse(readFileSync(join(spikePen, "agora.lib.pen"), "utf8"));

// fails if: the generator writes a library that differs from the versioned agora.lib.pen by a single byte
test("build-lib.mjs writes the versioned agora.lib.pen byte for byte", (t) => {
  const root = mkdtempSync(join(tmpdir(), "build-lib-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(spikePen, join(root, "design/spike-pen"), { recursive: true });
  cpSync(join(spikePen, "../../apps/web/src/assets/brand"), join(root, "apps/web/src/assets/brand"), {
    recursive: true,
  });

  const run = spawnSync(process.execPath, [join(root, "design/spike-pen/build-lib.mjs")], { encoding: "utf8" });

  assert.equal(run.status, 0, run.stderr);
  assert.ok(
    readFileSync(join(root, "design/spike-pen/agora.lib.pen")).equals(readFileSync(join(spikePen, "agora.lib.pen"))),
  );
});

const builtBy = async (file) => {
  const exported = Object.values(await import(pathToFileURL(join(families, file)).href));
  // A component a module exports both by name and in its `rows` counts once.
  const nodes = new Set(exported.flat(2).filter((node) => node?.reusable === true && node.metadata?.type === "agora"));
  return [...nodes].map((node) => node.metadata.component.split(" / ")[0]);
};

// fails if: a component is built outside the module of its area, so two families meet in the same file again (#228)
test("each component of the library is built in the module of its area", async () => {
  const modules = existsSync(families) ? readdirSync(families).filter((file) => file !== "nodes.mjs") : [];
  const areas = {};
  let built = 0;
  for (const file of modules) {
    for (const area of await builtBy(file)) {
      areas[area] = [...new Set([...(areas[area] ?? []), file])];
      built += 1;
    }
  }

  const expected = Object.fromEntries(
    [...new Set(library.children.map((node) => node.metadata.component.split(" / ")[0]))].map((area) => [
      area,
      [`${area.toLowerCase()}.mjs`],
    ]),
  );
  assert.deepEqual(areas, expected);
  assert.equal(built, library.children.length);
});
