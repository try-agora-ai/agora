// Checks the copyright notice of the code derived from Dust (ADR-0012, ADR-0077: the MIT license asks for the notice
// in every copy). The derived Rust files are listed in rust/dust-derived.txt and the TypeScript ones in
// dust-derived.txt; each one starts with the notice and the origin commit, every file with the notice is listed, and
// the crate or package of each keeps Dust's license in LICENSE-DUST.
//
// Usage: `node scripts/check-dust.mjs [root]`, as `bun run check:dust` in `bun run verify` and in the Rust CI job.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RUST_LIST = "rust/dust-derived.txt";
const TS_LIST = "dust-derived.txt";
const MARK = "Derived from the Dust core";
/** The TypeScript files come from Dust's core, front or connectors: the mark names which. */
const TS_MARK = /Derived from the Dust \w+:/;
const COPYRIGHT = "// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to Cargo.toml.";
const TS_COPYRIGHT = "Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to package.json.";
const LICENSE_LINES = ["Copyright (c) 2022 Stanislas Polu", "Permission is hereby granted, free of charge"];
/** The notice sits in the first lines of the file, before any code. */
const HEAD_LINES = 4;
const TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];
/** Build output and installed packages: never ours to check. */
const SKIPPED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "target",
  "coverage",
  "playwright-report",
  "test-results",
]);

/** The files under `dir` with one of `extensions`, relative to `base`, outside build output. */
function sourceFiles(dir, base, extensions) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : sourceFiles(path, base, extensions);
    return extensions.some((extension) => entry.name.endsWith(extension)) ? [path.slice(base.length + 1)] : [];
  });
}

/** The files a list names, without comments and without the Dust files each one comes from. */
function readList(path) {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.split(/\s+/)[0]);
}

function hasLicense(dir) {
  const license = join(dir, "LICENSE-DUST");
  const text = existsSync(license) ? readFileSync(license, "utf8") : "";
  return LICENSE_LINES.every((line) => text.includes(line));
}

function rustProblems(root) {
  const rust = join(root, "rust");
  const listed = readList(join(root, RUST_LIST));
  const problems = [];
  for (const file of listed) {
    const path = join(rust, file);
    if (!existsSync(path)) {
      problems.push(`${RUST_LIST} lists rust/${file}, which does not exist. Remove the line, or restore the file.`);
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
    if (!hasLicense(join(rust, crate))) {
      problems.push(`rust/${crate}/LICENSE-DUST must hold Dust's MIT license, copyright notice included.`);
    }
  }
  for (const file of sourceFiles(rust, rust, [".rs"])) {
    if (readFileSync(join(rust, file), "utf8").includes(MARK) && !listed.includes(file)) {
      problems.push(`rust/${file} says it is derived from Dust but is not listed in ${RUST_LIST}.`);
    }
  }
  return problems;
}

/** The package of `file`: the nearest folder above it with a package.json, relative to `root`. */
function packageOf(root, file) {
  let dir = dirname(file);
  while (dir !== "." && !existsSync(join(root, dir, "package.json"))) dir = dirname(dir);
  return dir;
}

function typescriptProblems(repository) {
  const root = resolve(repository);
  const listed = readList(join(root, TS_LIST));
  const problems = [];
  for (const file of listed) {
    const path = join(root, file);
    if (!existsSync(path)) {
      problems.push(`${TS_LIST} lists ${file}, which does not exist. Remove the line, or restore the file.`);
      continue;
    }
    // The notice wraps where the formatter breaks the comment, so its lines are read as one sentence.
    const head = readFileSync(path, "utf8")
      .split("\n")
      .slice(0, HEAD_LINES)
      .map((line) => line.replace(/^\/\/ ?/, ""))
      .join(" ");
    if (!TS_MARK.test(head) || !/commit [0-9a-f]{40}\./.test(head) || !head.includes(TS_COPYRIGHT)) {
      problems.push(
        `${file} is derived from Dust and must start with "// Derived from the Dust <core|front|connectors>: ` +
          `<Dust files>, commit <40 hex>. ${TS_COPYRIGHT}", in its first ${HEAD_LINES} lines.`,
      );
    }
    const pkg = packageOf(root, file);
    if (!hasLicense(join(root, pkg))) {
      problems.push(`${pkg}/LICENSE-DUST must hold Dust's MIT license, copyright notice included.`);
    }
  }
  for (const file of sourceFiles(root, root, TS_EXTENSIONS)) {
    if (file.startsWith("rust/")) continue;
    if (TS_MARK.test(readFileSync(join(root, file), "utf8")) && !listed.includes(file)) {
      problems.push(`${file} says it is derived from Dust but is not listed in ${TS_LIST}.`);
    }
  }
  return problems;
}

/** @param {string} root the repository */
export function findDustProblems(root) {
  return [...new Set([...rustProblems(root), ...typescriptProblems(root)])];
}

if (import.meta.main) {
  const root = process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url));
  const problems = findDustProblems(root);
  for (const problem of problems) console.error(`[check-dust] ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log("[check-dust] every file derived from Dust carries its notice.");
}
