// Fails when a pull request adds a dependency to any package.json without a line in the
// description that names it: `Dependência nova: <pacote> — <motivo>`, one line per package, visible on
// the pull request page and with a reason.
// It makes every addition visible to the founder and gives a made-up package name a place to be caught
// (ADR-0015).
//
// Usage:
//   node scripts/check-new-deps.mjs [<pr-description-file>] [--base <ref>]
//   node scripts/check-new-deps.mjs            # in CI: reads GITHUB_EVENT_PATH
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  fileAt,
  git,
  isPromotion,
  mergeBase,
  readPrContext,
  reasonProblem,
  repoRoot,
  visibleText,
} from "./pr-context.mjs";

const FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
/** The line is Portuguese because pull request descriptions are written in Portuguese. It may be a list item. */
const APPROVAL = /^[ \t]*(?:[-*+][ \t]+)?dependência nova:[ \t]*`?([^\s`]+)`?[ \t]*(?:—|–|-)[ \t]*(.*)$/gimu;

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
 * Names whose installed code a manifest replaces (Bun reads both fields). An entry here can swap the package behind
 * a name that is already declared, so it is new on its own (#42).
 */
const overriddenDependencies = (manifest) =>
  new Set([...Object.keys(manifest?.overrides ?? {}), ...Object.keys(manifest?.resolutions ?? {})]);

/**
 * @param {{ path: string, before: object | undefined, after: object }[]} manifests
 * @returns {{ name: string, path: string }[]} each dependency a manifest gained
 */
export function findNewDependencies(manifests) {
  const added = [];
  for (const { path, before, after } of manifests) {
    for (const names of [declaredDependencies, overriddenDependencies]) {
      const known = names(before);
      for (const name of names(after)) {
        if (!known.has(name)) added.push({ name, path });
      }
    }
  }
  return added;
}

/**
 * Reads the `Dependência nova:` lines of the description. Only what is visible on the pull request page
 * counts: a line inside an HTML comment is ignored.
 *
 * @returns {{ approved: Set<string>, refused: Map<string, string> }} the packages approved, and why the
 *   line of each of the others is refused
 */
export function readApprovals(body) {
  const approved = new Set();
  const refused = new Map();
  for (const match of visibleText(body).matchAll(APPROVAL)) {
    const refusal = reasonProblem(match[2]);
    if (refusal) refused.set(match[1], `The "Dependência nova: ${match[1]}" line ${refusal}`);
    else approved.add(match[1]);
  }
  for (const name of approved) refused.delete(name);
  return { approved, refused };
}

/** Package names approved in the description; a line that is hidden or says too little does not count. */
export const approvedDependencies = (body) => readApprovals(body).approved;

function main(argv) {
  const context = readPrContext(argv, process.env);
  if (context.skip) {
    console.log(`check:new-deps: skipped, ${context.skip}`);
    return 0;
  }
  if (isPromotion(context)) {
    console.log("check:new-deps: skipped, development is being promoted to main and was checked on the way in");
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
  const { approved, refused } = readApprovals(context.body);
  const missing = added.filter(({ name }) => !approved.has(name));
  if (missing.length === 0) {
    console.log(`check:new-deps: ${added.length} new dependency(ies), all named in the description`);
    return 0;
  }
  for (const { name, path } of missing) {
    console.error(
      refused.get(name) ?? `${path}: new dependency "${name}" is not named in the pull request description.`,
    );
  }
  console.error(
    "\nConfirm that each package exists on the registry and is the one you mean, then add one line per package to " +
      'the pull request description, outside any HTML comment: "Dependência nova: <pacote> — <motivo>", with a ' +
      "reason of at least three words.",
  );
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
