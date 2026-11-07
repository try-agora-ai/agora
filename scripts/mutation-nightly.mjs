// #1013, ADR-0114: the mutation of what entered `development` since the mutation baseline, which no pull request runs
// any more. Each source file runs alone, with the budget of ADR-0075, under a ceiling for the whole step, and the report
// names the pull request that brought each surviving line in. `ci-nightly.mjs` reads the report, opens or updates the
// issue and moves the baseline.
//
// Usage: node scripts/mutation-nightly.mjs <since>
//        node scripts/mutation-nightly.mjs --seed [ref]   (sets the baseline at ref, by default origin/development)
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stateDir } from "./ci-local.mjs";
import { mutationPlan } from "./mutation-changed.mjs";

const script = fileURLToPath(import.meta.url);
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const RESULT = /^(Survived|NoCoverage) (\S+):(\d+) (\S+)$/gm;
const NOISE = /^mutation: (target|time budget \d|apps\/|packages\/)/;

const FILE_BUDGET_MS = 600_000;
const DEFAULT_CEILING_MINUTES = 90;

export const reportPath = () => join(stateDir(), "nightly-mutation.json");
export const baselinePath = () => join(stateDir(), "mutation-baseline");

/**
 * The commit the mutation starts from, and the files already proven clean at a later commit since it. A missing or
 * unreadable file is no baseline.
 *
 * @returns {{ sha: string, proven: Record<string, string> } | undefined}
 */
export function readBaseline(path = baselinePath()) {
  try {
    const baseline = JSON.parse(readFileSync(path, "utf8"));
    return typeof baseline?.sha === "string" ? { sha: baseline.sha, proven: baseline.proven ?? {} } : undefined;
  } catch {
    return undefined;
  }
}

export function writeBaseline(baseline, path = baselinePath()) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(baseline, null, 2)}\n`);
}

/**
 * Only a clean report moves the baseline to the night's commit. Otherwise it stays, and the files proven clean that
 * night are remembered, so the next night spends its ceiling on the rest: the left-over files carry over.
 */
export function nextBaseline(baseline, report) {
  if (report.since !== baseline.sha) return baseline;
  if (report.survivors.length === 0 && report.unproven.length === 0) return { sha: report.head, proven: {} };
  return {
    sha: baseline.sha,
    proven: { ...baseline.proven, ...Object.fromEntries(report.proven.map((file) => [file, report.head])) },
  };
}

/** The ceiling of the whole step, from AGORA_MUTATION_NIGHTLY_MINUTES, 90 minutes by default. */
export function ceilingMs(env = process.env) {
  const minutes = Number(env.AGORA_MUTATION_NIGHTLY_MINUTES ?? DEFAULT_CEILING_MINUTES);
  return (minutes > 0 ? minutes : DEFAULT_CEILING_MINUTES) * 60_000;
}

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
  // Already in the baseline: an older line the diff reaches, as the one below a changed mark (ADR-0075).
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

/** A file proven clean at `at` that has not changed since needs no second run. */
function stillProven(root, file, at) {
  if (!at) return false;
  try {
    execFileSync("git", ["diff", "--quiet", at, "HEAD", "--", file], { cwd: root, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const lastReason = (output) =>
  output
    .split("\n")
    .map((each) => each.trim())
    .filter((each) => each && !NOISE.test(each))
    .at(-1)
    ?.slice(0, 300) ?? "no output";

/**
 * @param {object} deps
 * @param {string} deps.root
 * @param {string} deps.since the baseline's commit
 * @param {(file: string, budgetMs: number) => Promise<{ code: number, output: string }>} deps.mutate one file's run,
 * one at a time: it rewrites the sources
 * @param {Record<string, string>} [deps.proven] files already proven clean since `since`, and at which commit
 * @param {number} [deps.ceiling] the whole step's time, in ms
 * @param {() => number} [deps.now]
 */
export async function mutateSince({ root, since, mutate, proven = {}, ceiling = Infinity, now = Date.now }) {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const deadline = now() + ceiling;
  const survivors = [];
  const unproven = [];
  const clean = [];
  for (const file of targets(root, since)) {
    if (stillProven(root, file, proven[file])) continue;
    const left = deadline - now();
    if (left <= 0) {
      // ADR-0114: the ceiling keeps the night from holding the CI lock for hours; what it cuts carries over.
      unproven.push({
        file,
        code: null,
        reason: `not reached: the ceiling of ${Math.round(ceiling / 60_000)} min ran out`,
      });
      continue;
    }
    const { code, output } = await mutate(file, Math.min(FILE_BUDGET_MS, left));
    const found = parseResults(output);
    for (const result of found) survivors.push({ ...result, ...sourceOf(root, since, result.file, result.line) });
    if (code === 0 && found.length === 0) clean.push(file);
    // A run that errs, runs out of time or refuses an exception proves nothing about the file's other mutants.
    else if (!(code === 1 && found.length > 0)) unproven.push({ file, code, reason: lastReason(output) });
  }
  return { since, head, survivors, unproven, proven: clean };
}

/** The run of one file, shown as it goes and kept for the report. */
function mutateFile(since) {
  return (file, budgetMs) =>
    new Promise((done) => {
      const child = spawn(
        process.execPath,
        [
          join(repoRoot, "scripts/mutation-changed.mjs"),
          "--base",
          since,
          "--only",
          file,
          "--timeout-ms",
          String(Math.max(1, Math.floor(budgetMs))),
        ],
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
  const [first, second] = process.argv.slice(2);
  if (first === "--seed") {
    const sha = execFileSync("git", ["rev-parse", second ?? "origin/development"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();
    writeBaseline({ sha, proven: {} });
    console.log(`mutation: baseline set at ${sha}`);
    process.exit(0);
  }
  if (!first) {
    console.error("Usage: node scripts/mutation-nightly.mjs <since> | --seed [ref]");
    process.exit(2);
  }
  const baseline = readBaseline();
  const ceiling = ceilingMs();
  console.log(`mutation: nightly, since ${first}, ceiling ${ceiling / 60_000} min`);
  const report = await mutateSince({
    root: repoRoot,
    since: first,
    mutate: mutateFile(first),
    proven: baseline?.sha === first ? baseline.proven : {},
    ceiling,
  });
  mkdirSync(dirname(reportPath()), { recursive: true });
  writeFileSync(reportPath(), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`mutation: ${report.survivors.length} survivors, ${report.unproven.length} files unproven`);
  process.exitCode = report.survivors.length === 0 && report.unproven.length === 0 ? 0 : 1;
}
