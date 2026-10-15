// Checks that the Node in use is the version pinned in `.nvmrc`. Runs before `bun run verify` and
// `bun run dev`, because `bun install` does not refuse another version (ADR-0001).
//
// This file must run on old Node versions: no recent syntax or API.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Returns the error message, or `undefined` when the version in use is the expected one. */
export function nodeVersionProblem(nvmrc, current) {
  const expected = String(nvmrc).trim().replace(/^v/, "").split(".")[0];
  const major = String(current).replace(/^v/, "").split(".")[0];
  if (!/^\d+$/.test(expected)) {
    return `.nvmrc does not contain a Node version: "${String(nvmrc).trim()}". Write the major version there.`;
  }
  if (major === expected) return undefined;
  const fix = "Switch versions (for example, `nvm use`) and run again.";
  return `This repository uses Node.js ${expected} (see .nvmrc); the Node in use is ${current}. ${fix}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problem = nodeVersionProblem(
    readFileSync(new URL("../.nvmrc", import.meta.url), "utf8"),
    process.versions.node,
  );
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
}
