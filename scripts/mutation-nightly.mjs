// #1013, ADR-0114: the mutation of what entered `development` since the last green night, which no pull request runs
// any more. Each source file runs alone, with the whole budget of ADR-0075, and the report names the pull request that
// brought each surviving line in. `ci-nightly.mjs` reads the report and opens or updates the issue.
//
// Usage: node scripts/mutation-nightly.mjs <since>
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stateDir } from "./ci-local.mjs";
import { mutationPlan } from "./mutation-changed.mjs";

const script = fileURLToPath(import.meta.url);
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const RESULT = /^(Survived|NoCoverage) (\S+):(\d+) (\S+)$/gm;
const NOISE = /^mutation: (target|time budget \d|apps\/|packages\/)/;

export const reportPath = () => join(stateDir(), "nightly-mutation.json");

/** The mutants the tests did not catch, as `mutation-changed.mjs` prints them. */
export const parseResults = (output) =>
  [...output.matchAll(RESULT)].map(([, status, file, line, mutator]) => ({
    status,
    file,
    line: Number(line),
    mutator,
  }));

/**
 * The commit that last wrote the line, and the pull request that brought it into `development`: the first commit of the
 * branch's own line of history that holds it, a merge "Merge pull request #N" or a commit ending in "(#N)".
 */
export function sourceOf(root, since, file, line) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const commit = git("blame", "--porcelain", "-L", `${line},${line}`, "HEAD", "--", file).split(" ")[0];
  const holds = (entry) => {
    try {
      git("merge-base", "--is-ancestor", commit, entry);
      return true;
    } catch {
      return false;
    }
  };
  // Already in the last green night: an older line the diff reaches, as the one below a changed mark (ADR-0075).
  if (holds(since)) return { commit, pr: undefined };
  const entry = git("rev-list", "--first-parent", "--reverse", `${since}..HEAD`)
    .split("\n")
    .filter(Boolean)
    .find(holds);
  if (!entry) return { commit, pr: undefined };
  const subject = git("log", "-1", "--format=%s", entry);
  const pr = /^Merge pull request #(\d+)/.exec(subject)?.[1] ?? /\(#(\d+)\)\s*$/.exec(subject)?.[1];
  return { commit, pr: pr === undefined ? undefined : Number(pr) };
}

/** The source files with new lines since `since`, from the root, in the order of the plan. */
function targets(root, since) {
  const files = mutationPlan(root, since).flatMap(({ directory, mutate }) =>
    mutate.map((target) => `${directory}/${target.replace(/:\d+-\d+$/, "")}`),
  );
  return [...new Set(files)];
}

/**
 * @param {object} deps
 * @param {string} deps.root
 * @param {string} deps.since the last green night's commit
 * @param {(file: string) => Promise<{ code: number, output: string }>} deps.mutate one file's run, one at a time: it
 * rewrites the sources
 */
export async function mutateSince({ root, since, mutate }) {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const survivors = [];
  const unproven = [];
  for (const file of targets(root, since)) {
    const { code, output } = await mutate(file);
    const found = parseResults(output);
    for (const result of found) survivors.push({ ...result, ...sourceOf(root, since, result.file, result.line) });
    // A run that errs, runs out of time or refuses an exception proves nothing about the file's other mutants.
    if (code !== 0 && !(code === 1 && found.length > 0)) {
      const reason = output
        .split("\n")
        .map((each) => each.trim())
        .filter((each) => each && !NOISE.test(each))
        .at(-1);
      unproven.push({ file, code, reason: reason?.slice(0, 300) ?? "no output" });
    }
  }
  return { since, head, survivors, unproven };
}

/** The run of one file, shown as it goes and kept for the report. */
function mutateFile(since) {
  return (file) =>
    new Promise((done) => {
      const child = spawn(
        process.execPath,
        [join(repoRoot, "scripts/mutation-changed.mjs"), "--base", since, "--only", file],
        { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] },
      );
      let output = "";
      child.stdout.on("data", (chunk) => {
        process.stdout.write(chunk);
        output += chunk;
      });
      child.stderr.on("data", (chunk) => {
        process.stderr.write(chunk);
        output += chunk;
      });
      child.on("error", (error) => {
        output += `${error.message}\n`;
      });
      child.on("close", (code) => done({ code: code ?? 2, output }));
    });
}

if (process.argv[1] === script) {
  const since = process.argv[2];
  if (!since) {
    console.error("Usage: node scripts/mutation-nightly.mjs <since>");
    process.exit(2);
  }
  console.log(`mutation: nightly, since ${since}`);
  const report = await mutateSince({ root: repoRoot, since, mutate: mutateFile(since) });
  mkdirSync(dirname(reportPath()), { recursive: true });
  writeFileSync(reportPath(), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`mutation: ${report.survivors.length} survivors, ${report.unproven.length} files unproven`);
  process.exitCode = report.survivors.length === 0 && report.unproven.length === 0 ? 0 : 1;
}
