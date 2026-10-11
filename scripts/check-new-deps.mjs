// Fails when a pull request adds a dependency to any package.json without a line in the
// description that names it: `Dependência nova: <pacote> — <motivo>`, one line per package.
// It makes every addition visible to the founder and gives a made-up package name a place to be caught
// (ADR-0015).
//
// Usage:
//   node scripts/check-new-deps.mjs [<pr-description-file>] [--base <ref>]
//   node scripts/check-new-deps.mjs            # in CI: reads GITHUB_EVENT_PATH
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fileAt, git, mergeBase, readPrContext, repoRoot } from "./pr-context.mjs";

const FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
/** The line is Portuguese because pull request descriptions are written in Portuguese. */
const APPROVAL = /^dependência nova:[ \t]*`?([^\s`]+)`?[ \t]*(?:—|–|-)[ \t]*(.*)$/gimu;

/** Names declared in a manifest, without the packages of this repository (`workspace:`). */
function declaredDependencies(manifest) {
  const names = new Set();
  for (const field of FIELDS) {
    for (const [name, spec] of Object.entries(manifest?.[field] ?? {})) {
      if (!String(spec).startsWith("workspace:")) names.add(name);
    }
  }
  return names;
}

/**
 * @param {{ path: string, before: object | undefined, after: object }[]} manifests
 * @returns {{ name: string, path: string }[]} each dependency a manifest gained
 */
export function findNewDependencies(manifests) {
  const added = [];
  for (const { path, before, after } of manifests) {
    const known = declaredDependencies(before);
    for (const name of declaredDependencies(after)) {
      if (!known.has(name)) added.push({ name, path });
    }
  }
  return added;
}

/** Package names approved in the description; a line without a reason does not count. */
export function approvedDependencies(body) {
  const approved = new Set();
  for (const match of (body ?? "").matchAll(APPROVAL)) {
    if (/\p{L}{3,}/u.test(match[2])) approved.add(match[1]);
  }
  return approved;
}

function main(argv) {
  const context = readPrContext(argv, process.env);
  if (context.skip) {
    console.log(`check:new-deps: skipped, ${context.skip}`);
    return 0;
  }
  const base = mergeBase(context.base, context.head);
  const paths = git(["ls-files", "-co", "--exclude-standard", "--", "package.json", "**/package.json"])
    .split("\n")
    .filter(Boolean);
  const manifests = paths.map((path) => {
    const before = fileAt(base, path);
    return {
      path,
      before: before === undefined ? undefined : JSON.parse(before),
      after: JSON.parse(readFileSync(join(repoRoot, path), "utf8")),
    };
  });

  const added = findNewDependencies(manifests);
  const approved = approvedDependencies(context.body);
  const missing = added.filter(({ name }) => !approved.has(name));
  if (missing.length === 0) {
    console.log(`check:new-deps: ${added.length} new dependency(ies), all named in the description`);
    return 0;
  }
  for (const { name, path } of missing) {
    console.error(`${path}: new dependency "${name}" is not named in the pull request description.`);
  }
  console.error(
    "\nConfirm that each package exists on the registry and is the one you mean, then add one line per package to " +
      'the pull request description: "Dependência nova: <pacote> — <motivo>".',
  );
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
