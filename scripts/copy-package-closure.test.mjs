import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { packageClosure } from "./copy-package-closure.mjs";

const script = fileURLToPath(new URL("./copy-package-closure.mjs", import.meta.url));

function writePackage(dir, manifest) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "index.js"), `module.exports = ${JSON.stringify(manifest.name)};\n`);
}

/**
 * Bun's isolated layout: each package lives in its own store folder, beside links to its dependencies.
 * app → pg (store) → pg-pool, pg-types (store) → postgres-array; pg-native is optional and absent.
 */
function isolatedTree() {
  const root = mkdtempSync(join(tmpdir(), "closure-"));
  const store = (name) => join(root, "node_modules/.store", name, "node_modules");
  const link = (target, path) => {
    mkdirSync(join(path, ".."), { recursive: true });
    symlinkSync(target, path);
  };
  writePackage(join(store("pg"), "pg"), {
    name: "pg",
    dependencies: { "pg-pool": "1", "pg-types": "1" },
    optionalDependencies: { "pg-native": "1" },
    peerDependencies: { "pg-cloudflare": "1" },
  });
  writePackage(join(store("pg-pool"), "pg-pool"), { name: "pg-pool", peerDependencies: { pg: "1" } });
  writePackage(join(store("pg-types"), "pg-types"), { name: "pg-types", dependencies: { "postgres-array": "1" } });
  writePackage(join(store("postgres-array"), "postgres-array"), { name: "postgres-array" });
  link(join(store("pg-pool"), "pg-pool"), join(store("pg"), "pg-pool"));
  link(join(store("pg-types"), "pg-types"), join(store("pg"), "pg-types"));
  link(join(store("pg"), "pg"), join(store("pg-pool"), "pg"));
  link(join(store("postgres-array"), "postgres-array"), join(store("pg-types"), "postgres-array"));
  link(join(store("pg"), "pg"), join(root, "app/node_modules/pg"));
  return { root, app: join(root, "app") };
}

// fails if: a dependency of a dependency is left out, an absent optional one is required, or a link is not followed
test("the closure of a package holds every package it needs at run time, as installed", (t) => {
  const { root, app } = isolatedTree();
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const closure = packageClosure(app, ["pg"]);

  assert.deepEqual([...closure.keys()].sort(), ["pg", "pg-pool", "pg-types", "postgres-array"]);
  assert.match(closure.get("postgres-array"), /\.store\/postgres-array\/node_modules\/postgres-array$/);
});

// fails if: a package that is not installed passes in silence, and the image starts without it
test("a required package that is not installed is an error naming it", (t) => {
  const { root, app } = isolatedTree();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  rmSync(join(root, "node_modules/.store/pg-types/node_modules/postgres-array"), { recursive: true });

  assert.throws(() => packageClosure(app, ["pg"]), /postgres-array is not installed/);
});

// fails if: the copy keeps the links, which point outside the image, instead of the files
test("the command copies the closure into a flat node_modules, with files and not links", (t) => {
  const { root, app } = isolatedTree();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = join(root, "out");

  const run = spawnSync(process.execPath, [script, app, out, "pg"], { encoding: "utf8" });

  assert.equal(run.status, 0, run.stderr);
  for (const name of ["pg", "pg-pool", "pg-types", "postgres-array"]) {
    assert.equal(readFileSync(join(out, "node_modules", name, "index.js"), "utf8"), `module.exports = "${name}";\n`);
  }
  assert.equal(lstatSync(join(out, "node_modules/pg")).isSymbolicLink(), false);
});
