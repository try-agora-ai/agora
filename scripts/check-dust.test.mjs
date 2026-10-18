import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findDustProblems } from "./check-dust.mjs";

const NOTICE = [
  "// Derived from the Dust core: core/src/data_sources/splitter.rs, commit 97790b47b2b9f71777e04b97e5bc8e2aa5a32963.",
  "// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to Cargo.toml.",
  "",
].join("\n");
const LICENSE = "Copyright (c) 2022 Stanislas Polu\n\nPermission is hereby granted, free of charge, to any person…\n";

/** A repository with the given files, relative to its root. */
function repository(files) {
  const root = mkdtempSync(join(tmpdir(), "check-dust-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const valid = {
  "rust/dust-derived.txt": "# header\ncrates/core/src/split.rs core/src/data_sources/splitter.rs\n",
  "rust/crates/core/LICENSE-DUST": LICENSE,
  "rust/crates/core/src/split.rs": `${NOTICE}pub fn split() {}\n`,
  "rust/crates/core/src/lib.rs": "mod split;\n",
};

// fails if: the check refuses a repository where every derived file carries its notice
test("listed files with the notice and the license pass", (t) => {
  const root = repository(valid);
  t.after(() => rmSync(root, { recursive: true }));
  assert.deepEqual(findDustProblems(root), []);
});

// fails if: a derived file loses its copyright line and the check stays green
test("a listed file without the notice fails", (t) => {
  const root = repository({ ...valid, "rust/crates/core/src/split.rs": "pub fn split() {}\n" });
  t.after(() => rmSync(root, { recursive: true }));
  assert.equal(findDustProblems(root).length, 1);
  assert.match(findDustProblems(root)[0], /split\.rs is derived from Dust and must start with/);
});

// fails if: the crate's copy of Dust's license can go missing
test("a crate without LICENSE-DUST fails", (t) => {
  const { "rust/crates/core/LICENSE-DUST": _, ...files } = valid;
  const root = repository(files);
  t.after(() => rmSync(root, { recursive: true }));
  assert.deepEqual(findDustProblems(root), [
    "rust/crates/core/LICENSE-DUST must hold Dust's MIT license, copyright notice included.",
  ]);
});

// fails if: a file that says it comes from Dust is left out of the list, so its notice is never checked again
test("a file with the notice that is not listed fails", (t) => {
  const root = repository({ ...valid, "rust/crates/core/src/index.rs": `${NOTICE}pub fn index() {}\n` });
  t.after(() => rmSync(root, { recursive: true }));
  assert.deepEqual(findDustProblems(root), [
    "rust/crates/core/src/index.rs says it is derived from Dust but is not listed in rust/dust-derived.txt.",
  ]);
});

// fails if: the repository itself is out of order
test("the repository's derived files carry their notice", () => {
  assert.deepEqual(findDustProblems(fileURLToPath(new URL("../", import.meta.url))), []);
});
