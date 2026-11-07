import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import config from "../stryker.config.mjs";
import { writeReceipt } from "./mutation-receipt.mjs";

const script = fileURLToPath(import.meta.url);
const temp = (...args) => execFileSync("mktemp", args, { encoding: "utf8" }).trim();

export function lineRanges(patch) {
  return [...patch.matchAll(/^@@ .* \+(\d+)(?:,(\d+))? @@/gm)].flatMap(([, start, count = "1"]) =>
    Number(count) === 0 ? [] : [`${start}-${Number(start) + Number(count) - 1}`],
  );
}

const MARK_WORDS = /\bStryker (?:disable|restore)\b/;
const JUSTIFIED_MARK = /^\s*\/\/ Stryker disable next-line ([A-Za-z]+): (\S.*?)\s*$/;

/**
 * ADR-0075, #883: every Stryker comment of a source, as marks in the one accepted form and the lines of all the others.
 * A mark's target is the line right below it, or below the marks stacked with it, one per mutator.
 */
function readMarks(text) {
  const lines = text.split("\n");
  const marks = [];
  const malformed = [];
  lines.forEach((line, index) => {
    if (!MARK_WORDS.test(line)) return;
    const [, mutator, reason] = JUSTIFIED_MARK.exec(line) ?? [];
    // Stryker compares mutator names in lower case, so `ALL` also means every mutator.
    if (!mutator || mutator.toLowerCase() === "all") {
      malformed.push(index + 1);
      return;
    }
    let below = index + 1;
    while (MARK_WORDS.test(lines[below] ?? "")) below += 1;
    marks.push({ line: index + 1, mutator, reason, target: below + 1 });
  });
  return { marks, malformed };
}

const rangesCover = (ranges, line) =>
  ranges.some((range) => {
    const [start, end] = range.split("-").map(Number);
    return start <= line && line <= end;
  });

/** ADR-0075, #883: a mark in the diff is judged on the mutants of its code, even when that code did not change. */
function withMarkedCode(text, ranges) {
  const added = readMarks(text)
    .marks.filter(({ line, target }) => rangesCover(ranges, line) && !rangesCover(ranges, target))
    .map(({ target }) => `${target}-${target}`);
  return [...ranges, ...new Set(added)];
}

/** ADR-0075, #883: which Ignored results a mark justifies, and what is refused: other forms, unmarked and dead marks. */
function auditExceptions(sources, results) {
  const justified = new Set();
  const refused = [];
  const ignored = results.filter(({ status }) => status === "Ignored");
  const fileOf = (result) => relative(process.cwd(), result.fileName);
  const hides = (file, mark, result) =>
    fileOf(result) === file &&
    result.location.start.line === mark.target &&
    result.mutatorName === mark.mutator &&
    result.statusReason === mark.reason;
  for (const [file, { text, ranges }] of sources) {
    const { marks, malformed } = readMarks(text);
    for (const line of malformed) {
      refused.push(`${file}:${line} only "// Stryker disable next-line <mutator>: <reason>" is accepted`);
    }
    for (const mark of marks) {
      const hidden = ignored.filter((result) => hides(file, mark, result));
      for (const result of hidden) justified.add(result);
      if (hidden.length === 0 && rangesCover(ranges, mark.target)) {
        refused.push(`${file}:${mark.line} no ${mark.mutator} mutant on line ${mark.target} for this mark`);
      }
    }
  }
  for (const result of ignored) {
    if (justified.has(result)) continue;
    const place = `${fileOf(result)}:${result.location.start.line}`;
    refused.push(`${place} ${result.mutatorName} ignored without an accepted mark right above the line`);
  }
  return { justified, refused };
}

/**
 * @param {string} root
 * @param {string} base
 * @param {string} [only] one source file, from the root: the nightly run mutates file by file, each with the whole
 * budget (ADR-0114)
 */
export function mutationPlan(root, base, only) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const ancestor = git("merge-base", base, "HEAD").trim();
  const untracked = git("ls-files", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean);
  const changed = git("diff", "--no-renames", "--name-only", "--diff-filter=AM", "-z", ancestor).split("\0");
  const groups = new Map();
  for (const path of [...new Set([...changed, ...untracked])].sort()) {
    if (!/^(apps|packages)\/[^/]+\/src\/.+\.tsx?$/.test(path) || /\.(d|generated)\.tsx?$/.test(path)) continue;
    const directory = path.split("/").slice(0, 2).join("/");
    const file = path.slice(directory.length + 1);
    if (!groups.has(directory)) groups.set(directory, { directory, mutate: [], tests: [] });
    const group = groups.get(directory);
    if (/\.(test|spec)\.tsx?$/.test(file)) {
      group.tests.push(file);
      continue;
    }
    if (only !== undefined && path !== only) continue;
    // ADR-0075: test support; what guards it is the test that proves the leak it stops, not a mutant of one hook.
    if (file.startsWith("src/testing/")) continue;
    const text = readFileSync(join(root, path), "utf8");
    if (!text) continue;
    const ranges = untracked.includes(path)
      ? [`1-${text.split("\n").length - Number(text.endsWith("\n"))}`]
      : lineRanges(git("diff", "--no-ext-diff", "--no-renames", "--unified=0", ancestor, "--", path));
    group.mutate.push(...withMarkedCode(text, ranges).map((range) => `${file}:${range}`));
  }
  return [...groups.values()].filter((group) => group.mutate.length > 0);
}

export function resultCode(results, audit = { justified: new Set(), refused: [] }) {
  const decided = ["Killed", "Timeout", "Survived", "NoCoverage"];
  const undecided = (result) => !decided.includes(result.status) && !audit.justified.has(result);
  if (audit.refused.length > 0 || results.some(undecided)) return 2;
  return results.some(({ status }) => ["Survived", "NoCoverage"].includes(status)) ? 1 : 0;
}

/** Stryker's own limit for the initial test run, in minutes, when `--dry-run-timeout-minutes` is not given. */
const DRY_RUN_MINUTES = 5;

async function worker({ directory, mutate, tests, configFile, tempDirName, dryRunTimeoutMinutes, countsFile }) {
  const { Stryker } = await import("@stryker-mutator/core");
  const minutes = dryRunTimeoutMinutes ?? DRY_RUN_MINUTES;
  const options = {
    ...config,
    mutate,
    tempDirName,
    dryRunTimeoutMinutes: minutes,
    vitest: { configFile, pool: "forks" },
  };
  // Read before the run: Stryker instruments these same files in place.
  const sources = new Map();
  for (const target of mutate) {
    const [, file, range] = /^(.*):(\d+-\d+)$/.exec(target) ?? [];
    if (!sources.has(file)) sources.set(file, { text: readFileSync(file, "utf8"), ranges: [] });
    sources.get(file).ranges.push(range);
  }
  const startedAt = performance.now();
  let results;
  try {
    results = await new Stryker(options).runMutationTest();
  } catch (error) {
    // #782: Stryker throws the same error for a failed and for a timed-out initial run; a run that took the whole limit
    // is the timed-out one, and the person needs to know which tests and how to give them more.
    if (!String(error?.message).includes("initial test run") || performance.now() - startedAt < minutes * 60_000) {
      throw error;
    }
    console.error(
      `mutation: the initial test run of ${directory} (tests: ${tests.join(", ") || "all related tests"}) did not end in ${minutes} min; give it more with --dry-run-timeout-minutes <minutes>`,
    );
    return 2;
  }
  const counts = {};
  for (const { status } of results) counts[status] = (counts[status] ?? 0) + 1;
  writeFileSync(countsFile, JSON.stringify(counts));
  for (const result of results) {
    console.log(
      `${result.status} ${directory}/${relative(process.cwd(), result.fileName)}:${result.location.start.line} ${result.mutatorName}`,
    );
  }
  const audit = auditExceptions(sources, results);
  for (const result of audit.justified) {
    console.log(
      `mutation: exception ${directory}/${relative(process.cwd(), result.fileName)}:${result.location.start.line} ${result.mutatorName} ${JSON.stringify(result.replacement)}: ${result.statusReason}`,
    );
  }
  for (const refusal of audit.refused) console.error(`mutation: refused exception ${directory}/${refusal}`);
  return resultCode(results, audit);
}

// #769: one handler for the whole run, installed before any work and never removed: a second signal while the source
// is restored would otherwise kill the CLI with the source still instrumented.
const run = { interrupted: 0, stop: () => undefined };
function onSignal(signal) {
  run.interrupted ||= signal === "SIGINT" ? 130 : 143;
  run.stop();
}

async function runWorker(cwd, input, remaining) {
  const child = spawn(process.execPath, [script, "--worker", JSON.stringify(input)], {
    cwd,
    stdio: "inherit",
    detached: true,
  });
  const stop = () => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      // A worker that has already exited has no process group left to stop.
      if (error.code !== "ESRCH") throw error;
    }
  };
  let timedOut = false;
  const onTimeout = () => {
    console.error("mutation: time budget exceeded");
    timedOut = true;
    stop();
  };
  const timer = setTimeout(onTimeout, Math.max(1, remaining));
  run.stop = stop;
  try {
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 2));
    });
    return run.interrupted || (timedOut ? 2 : code);
  } finally {
    clearTimeout(timer);
    run.stop = () => undefined;
    stop();
  }
}

const option = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const baseOf = (args) => option(args, "--base") ?? "origin/development";

async function main(args, counts) {
  if (args[0] === "--worker") return worker(JSON.parse(args[1]));
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const base = baseOf(args);
  const budget = args.includes("--timeout-ms")
    ? Math.min(600_000, Number(args[args.indexOf("--timeout-ms") + 1]))
    : 600_000;
  const deadline = Date.now() + budget;
  console.log(`mutation: time budget ${budget} ms`);
  // #782: a plan whose tests take longer than Stryker's 5 minutes before any mutant runs, within the budget above.
  const dryRunTimeoutMinutes = args.includes("--dry-run-timeout-minutes")
    ? Number(args[args.indexOf("--dry-run-timeout-minutes") + 1])
    : undefined;
  if (dryRunTimeoutMinutes !== undefined && !(dryRunTimeoutMinutes > 0)) {
    console.error("mutation: --dry-run-timeout-minutes takes a number of minutes above 0");
    return 2;
  }
  const plan = mutationPlan(root, base, option(args, "--only"));
  if (plan.length === 0) console.log("mutation: no changed TypeScript source lines");
  for (const group of plan) {
    if (run.interrupted) return run.interrupted;
    const cwd = join(root, group.directory);
    const setups = () => readdirSync(cwd).filter((file) => /^stryker-setup-\d+\.js$/.test(file));
    if (setups().length > 0) {
      console.error(`mutation: existing runner setup in ${group.directory}`);
      return 2;
    }
    const original = join(cwd, existsSync(join(cwd, "vitest.config.ts")) ? "vitest.config.ts" : "vite.config.ts");
    const configFile = temp("--suffix=.mts", join(cwd, ".mutation-vitest.XXXXXX"));
    const tempDirName = temp("-d", join(root, ".mutation-sandbox.XXXXXX"));
    const countsFile = temp("--suffix=.json");
    const paths = new Set(group.mutate.map((range) => join(cwd, range.replace(/:\d+-\d+$/, ""))));
    const originals = new Map([...paths].map((path) => [path, readFileSync(path)]));
    try {
      console.log(`mutation: ${group.directory}, tests: ${group.tests.join(", ") || "all related tests"}`);
      for (const target of group.mutate) console.log(`mutation: target ${group.directory}/${target}`);
      writeFileSync(
        configFile,
        `import original from ${JSON.stringify(pathToFileURL(original).href)};
export default async (env) => { const config = await (typeof original === "function" ? original(env) : original);
return {...config, test: {...config.test, ${group.tests.length ? `include: ${JSON.stringify(group.tests)}` : ""}}}; };`,
      );
      const code = await runWorker(
        cwd,
        { ...group, configFile, tempDirName, dryRunTimeoutMinutes, countsFile },
        deadline - Date.now(),
      );
      const measured = readFileSync(countsFile, "utf8");
      for (const [status, count] of Object.entries(measured ? JSON.parse(measured) : {})) {
        counts[status] = (counts[status] ?? 0) + count;
      }
      if (code !== 0) return code;
    } finally {
      for (const [path, content] of originals) writeFileSync(path, content);
      for (const file of setups()) rmSync(join(cwd, file));
      rmSync(configFile, { force: true });
      rmSync(countsFile, { force: true });
      rmSync(tempDirName, { recursive: true, force: true });
    }
  }
  return run.interrupted;
}

/** The commit and whether the tree holds anything beyond it, untracked files included. */
function treeState() {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  return { sha: git("rev-parse", "HEAD"), clean: git("status", "--porcelain") === "" };
}

/** Clean at both ends and on the same commit: a change during the run, kept or undone, is not what was measured. */
export const cleanRun = (before, after) => before.clean && after.clean && after.sha === before.sha;

if (process.argv[1] === script) {
  const args = process.argv.slice(2);
  // #971, ADR-0108: a run under the CI lock leaves its receipt, which `ci:local` may take for this same commit. The tree
  // must be clean and on the same commit at both ends: a change during the run is not what was measured.
  const locked = args[0] !== "--worker" && Boolean(process.env.AGORA_CI_LOCKED);
  const before = locked
    ? {
        ...treeState(),
        // The base the plan measures from, taken before the run, as `mutationPlan` takes it.
        base: execFileSync("git", ["merge-base", baseOf(args), "HEAD"], { encoding: "utf8" }).trim(),
      }
    : undefined;
  const startedAt = new Date().toISOString();
  const counts = {};
  const exit = await main(args, counts);
  if (before) {
    const after = treeState();
    writeReceipt({
      sha: before.sha,
      clean: cleanRun(before, after),
      base: before.base,
      exit,
      counts,
      startedAt,
      finishedAt: new Date().toISOString(),
    });
  }
  process.exitCode = exit;
}
