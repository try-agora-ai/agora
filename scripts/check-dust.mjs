// Checks the copyright notice of the code derived from the Dust core (ADR-0012: the MIT license asks for the notice
// in every copy). The derived files are listed in rust/dust-derived.txt; each one starts with the notice and the
// origin commit, every file with the notice is listed, and the crate of each keeps Dust's license in LICENSE-DUST.
//
// Usage: `node scripts/check-dust.mjs [root]`, as `bun run check:dust` in `bun run verify` and in the Rust CI job.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const LIST = "rust/dust-derived.txt";
const MARK = "Derived from the Dust core";
const COPYRIGHT = "// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to Cargo.toml.";
const LICENSE_LINES = ["Copyright (c) 2022 Stanislas Polu", "Permission is hereby granted, free of charge"];
/** The notice sits in the first lines of the file, before any code. */
const HEAD_LINES = 4;

/** The `.rs` files under `dir`, relative to `base`, outside build output. */
function rustFiles(dir, base) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "target" ? [] : rustFiles(path, base);
    return entry.name.endsWith(".rs") ? [path.slice(base.length + 1)] : [];
  });
}

/** @param {string} root the repository */
export function findDustProblems(root) {
  const rust = join(root, "rust");
  const listed = readFileSync(join(root, LIST), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.split(/\s+/)[0]);
  const problems = [];
  for (const file of listed) {
    const path = join(rust, file);
    if (!existsSync(path)) {
      problems.push(`${LIST} lists rust/${file}, which does not exist. Remove the line, or restore the file.`);
      continue;
    }
    const head = readFileSync(path, "utf8").split("\n").slice(0, HEAD_LINES).join("\n");
    if (!head.includes(`// ${MARK}:`) || !/commit [0-9a-f]{40}\./.test(head) || !head.includes(COPYRIGHT)) {
      problems.push(
        `rust/${file} is derived from Dust and must start with "// ${MARK}: <Dust files>, commit <40 hex>." ` +
          `and the line "${COPYRIGHT}".`,
      );
    }
    const crate = file.split("/").slice(0, 2).join("/");
    const license = join(rust, crate, "LICENSE-DUST");
    const text = existsSync(license) ? readFileSync(license, "utf8") : "";
    if (!LICENSE_LINES.every((line) => text.includes(line))) {
      problems.push(`rust/${crate}/LICENSE-DUST must hold Dust's MIT license, copyright notice included.`);
    }
  }
  for (const file of rustFiles(rust, rust)) {
    if (readFileSync(join(rust, file), "utf8").includes(MARK) && !listed.includes(file)) {
      problems.push(`rust/${file} says it is derived from Dust but is not listed in ${LIST}.`);
    }
  }
  return [...new Set(problems)];
}

if (import.meta.main) {
  const root = process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url));
  const problems = findDustProblems(root);
  for (const problem of problems) console.error(`[check-dust] ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log("[check-dust] every file derived from Dust carries its notice.");
}
