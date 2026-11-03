// What a failed e2e step means (docs/DEVELOPMENT.md): every failed journey runs again once, on a quiet machine. Failing
// again is red, quarantined or not: a quarantine that passes a failure hid a real break of tools-and-agents. Passing is
// instability, which does not block and is recorded; two of them ask for an issue. Only a reviewed commit changes
// e2e/quarantine.txt, and being on it only means the journey already has its issue.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

const FLAKY_RUNS_TO_REPORT = 2;

/** `  1) e2e/x.spec.ts:100:1 › the title › 5. a step` → `e2e/x.spec.ts › the title`. Lines drift; titles do not. */
export function failedJourneys(output) {
  const keys = output.matchAll(/^\s+\d+\) (e2e\/\S+\.spec\.ts):\d+:\d+ › (.+?)(?: › .*)?\s*$/gm);
  return [...new Set([...keys].map(([, spec, title]) => `${spec} › ${title}`))].sort();
}

export function parseQuarantine(text) {
  return text
    .split("\n")
    .map((line) => line.replace(/\s+#.*$/, "").trim())
    .filter((line) => line && !line.startsWith("#"));
}

const readLedger = (path) =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("\t"))
    : [];

function record(path, label, kind, key) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${new Date().toISOString().slice(0, 10)}\t${label}\t${kind}\t${key}\n`);
}

const flakyRuns = (path, key) => readLedger(path).filter(([, , kind, each]) => kind === "flaky" && each === key).length;

/**
 * @param {object} run
 * @param {string} run.output what the failed e2e step printed
 * @param {string[]} run.quarantine the versioned list
 * @param {string} run.ledger the path of the ledger, kept across runs
 * @param {string} run.label who ran it: `pr812`, `nightly`
 * @param {() => Promise<{ code: number }>} run.rerun runs only the failed journeys again
 * @param {() => Promise<void>} run.quiet waits for the machine to calm down
 * @param {(key: string, runs: number) => void} run.unstable told from the second instability on, unless it is on the list
 * @returns {Promise<{ passed: boolean, notes: string[] }>}
 */
export async function settleE2eFailure({ output, quarantine, ledger, label, rerun, quiet, unstable }) {
  const failed = failedJourneys(output);
  // No journey named: the setup or the stack failed, which a retry of the failed journeys does not explain.
  if (failed.length === 0) return { passed: false, notes: [] };
  await quiet();
  const { code } = await rerun();
  if (code !== 0) return { passed: false, notes: [] };
  const known = new Set(quarantine);
  for (const key of failed) {
    record(ledger, label, "flaky", key);
    const runs = flakyRuns(ledger, key);
    if (!known.has(key) && runs >= FLAKY_RUNS_TO_REPORT) unstable(key, runs);
  }
  return { passed: true, notes: [`FLAKY passed on retry: ${failed.join("; ")}`] };
}
