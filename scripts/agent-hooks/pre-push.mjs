#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// ADR-0087: what is cheap enough to run on every push (goal: under 9 s on a one-package diff, #1092). The local CI runs the rest, on the exact commit.

const NO_COMMIT = /^0+$/;
const PROTECTED_REFS = new Set(["refs/heads/development", "refs/heads/main"]);
/** A change here can break the types of every package. */
const SHARED_TYPES = /^(package\.json|bun\.lock|tsconfig[^/]*\.json)$/;
const TYPED_SOURCE = /\.(ts|tsx|mts|cts)$|(^|\/)(package|tsconfig[^/]*)\.json$/;
const LINTED = /\.(ts|tsx|js|jsx|mjs|cjs|json|jsonc|css)$/;

export const parsePushLines = (text) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [localRef, localSha, remoteRef, remoteSha] = line.split(" ");
      return { localRef, localSha, remoteRef, remoteSha };
    });

/** The refs this push may not reach, deleting them included. */
export const refusedRefs = (updates) =>
  updates.filter(({ remoteRef }) => PROTECTED_REFS.has(remoteRef)).map(({ remoteRef }) => remoteRef);

/** The commits whose content this push publishes: not deletions, and not tags. */
export const commitsToCheck = (updates) =>
  updates.filter(({ localSha, remoteRef }) => !NO_COMMIT.test(localSha) && remoteRef.startsWith("refs/heads/"));

/** Each workspace with its name and what it depends on. */
export function readWorkspaces(root) {
  const workspaces = [];
  for (const parent of ["apps", "packages"].filter((name) => existsSync(join(root, name)))) {
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
      const file = join(root, parent, entry.name, "package.json");
      if (!entry.isDirectory() || !existsSync(file)) continue;
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      workspaces.push({
        dir: `${parent}/${entry.name}`,
        name: manifest.name,
        typed: Boolean(manifest.scripts?.typecheck),
        dependencies: Object.keys({
          ...manifest.dependencies,
          ...manifest.devDependencies,
          ...manifest.peerDependencies,
        }),
      });
    }
  }
  return workspaces;
}

/** The TypeScript projects a change can break: its own, and every workspace that depends on it, however indirectly. */
export function projectsToTypecheck(files, workspaces) {
  const roots = ["tests", "e2e"];
  const all = [...roots, ...workspaces.filter(({ typed }) => typed).map(({ dir }) => dir)];
  if (files.some((file) => SHARED_TYPES.test(file))) return all;
  const typedFiles = files.filter((file) => TYPED_SOURCE.test(file));
  const affected = new Set(typedFiles.flatMap((file) => workspaces.filter(({ dir }) => file.startsWith(`${dir}/`))));
  const seen = new Set(affected);
  for (const workspace of seen) {
    for (const other of workspaces) if (other.dependencies.includes(workspace.name)) seen.add(other);
  }
  const selected = [...seen].filter(({ typed }) => typed).map(({ dir }) => dir);
  // The root projects import from the workspaces, so a workspace change can break them too.
  const touchesRoots = seen.size > 0 || typedFiles.some((file) => roots.some((root) => file.startsWith(`${root}/`)));
  return touchesRoots ? [...roots, ...selected] : selected;
}

/**
 * The `bun check` runs for these projects. Each one uses every core by default, so from four projects side by side
 * the threads outnumber the cores and one thread each finishes sooner: 6.1 s instead of 7.7 s for the 7 projects a
 * change to the domain reaches, while 3 projects alone keep the default, 4.3 s against 5.1 s (#1092).
 */
export const typecheckRuns = (projects) =>
  projects.map((project) => ["check", "-p", project, ...(projects.length >= 4 ? ["--threads=1"] : [])]);

/**
 * The Biome run for these files. The type-aware rules (noFloatingPromises, noMisusedPromises, noImportCycles) make
 * Biome index the whole repository and the type declarations of every dependency before it lints even one file:
 * about 9 s of CPU. With one thread per core it spends 20 s of CPU on that work, taking it from the type checks
 * running beside it, while 4 threads finish as soon and spend 11 s (#1146).
 */
export const lintRun = (files) => [
  "ci",
  "--error-on-warnings",
  "--no-errors-on-unmatched",
  "--files-ignore-unknown=true",
  "--threads=4",
  ...files,
];

const git = (args) => {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { status: result.status ?? 1, stdout: result.stdout ?? "" };
};

/** Runs a tool, keeping its output whole so projects running side by side do not interleave. */
function passes(command, args) {
  return new Promise((done) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const output = [];
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    child.on("error", (error) => {
      process.stderr.write(`${command}: ${error.message}\n`);
      done(false);
    });
    child.on("close", (code) => {
      if (code !== 0) process.stderr.write(Buffer.concat(output));
      done(code === 0);
    });
  });
}

/** Returns the reason this push is refused, or null. */
async function check(updates) {
  const refused = refusedRefs(updates);
  if (refused.length) {
    return `a push to ${refused.join(", ")} is refused. Work reaches them by pull request (ADR-0016): push your branch and open one.`;
  }
  const commits = commitsToCheck(updates);
  if (commits.length === 0) return null;
  const head = git(["rev-parse", "HEAD"]).stdout.trim();
  // Lint and types read the working tree, so anything else would prove the wrong content.
  const other = commits.find(({ localSha }) => localSha !== head);
  if (other) {
    return `this push publishes ${other.localRef}, which is not the checked-out commit, so its checks would read other files. Check it out and push from there.`;
  }
  const base = ["origin/development", "origin/main"].find(
    (ref) => git(["rev-parse", "--verify", "-q", ref]).status === 0,
  );
  if (!base) return null;
  const changed = git(["diff", "--name-only", "--no-renames", "--diff-filter=d", "-z", `${base}...${head}`])
    .stdout.split("\0")
    .filter(Boolean);
  if (changed.length === 0) return null;
  const dirty = git(["status", "--porcelain", "--untracked-files=no", "-z", "--", ...changed]).stdout;
  if (dirty) {
    return "a file in this push has uncommitted changes, so its checks would read something other than what is published. Commit or set them aside and push again.";
  }
  const lint = changed.filter((file) => LINTED.test(file));
  const projects = projectsToTypecheck(changed, readWorkspaces("."));
  // A push of documents alone needs no tools, so a checkout without them can still publish one.
  if (lint.length + projects.length === 0) return null;
  const biome = join("node_modules", ".bin", "biome");
  if (!existsSync(biome)) {
    return "the project tools are not installed in this checkout. Run `bun install` and push again.";
  }
  // Lint and type checks only read files, so they run side by side: Biome takes about 2.4 s even on one file,
  // and in series that cost every push (#1092).
  const lintPasses = lint.length ? passes(biome, lintRun(lint)) : Promise.resolve(true);
  // ADR-0019 (#1091): `bun check` reports the same diagnostics as `tsc` in half the time.
  const typesPass = Promise.all(typecheckRuns(projects).map((args) => passes("bun", args)));
  const [linted, typed] = await Promise.all([lintPasses, typesPass]);
  const failed = projects.filter((_, index) => !typed[index]);
  const reasons = [
    linted ? null : "lint or formatting failed. Fix it with `bun run biome check --write <files>`.",
    failed.length ? `type errors in ${failed.join(", ")}. Fix them.` : null,
  ].filter(Boolean);
  return reasons.length ? `${reasons.join(" ")} Commit and push again.` : null;
}

async function main() {
  const started = performance.now();
  // #1092: the duration is printed every time, even when the hook itself fails, so a hook drifting past the goal
  // is seen before people skip it.
  let passed = false;
  try {
    const reason = await check(parsePushLines(readFileSync(0, "utf8")));
    if (reason) {
      process.stderr.write(`Push refused: ${reason}\n`);
      process.exitCode = 1;
    }
    passed = !reason;
  } finally {
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    process.stderr.write(`pre-push: ${passed ? "ok" : "refused"} in ${seconds}s\n`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
