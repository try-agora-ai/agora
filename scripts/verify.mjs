import { globSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runSteps } from "./run-steps.mjs";

export const staticChecks = [
  "check:node",
  "lint",
  "check:deps",
  "check:boundaries",
  "check:unused",
  "check:patterns",
  "check:glossary",
  "check:skills",
  "check:agents",
  "check:tokens",
  "check:docs",
  "check:core-schemas",
  "check:dust",
  "check:fake-api-reads",
];

export function verificationConcurrency(value, cpus = availableParallelism()) {
  return value === undefined ? Math.max(1, Math.floor(cpus / 2)) : Number(value);
}

export async function verify(root, concurrency, testConcurrency = 1, execute) {
  const step = (name, args = [name]) => ({ name, command: ["bun", "run", ...args], cwd: root });
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const tests = globSync(
    pkg.workspaces.packages.map((pattern) => `${pattern}/package.json`),
    { cwd: root },
  )
    .sort()
    .map((path) => JSON.parse(readFileSync(join(root, path), "utf8")))
    .filter((workspace) => workspace.scripts?.test)
    .map((workspace) => step(`test ${workspace.name}`, ["--filter", workspace.name, "test"]));
  const mutations = [step("test:mutation:changed")];
  const groups = [
    [step(staticChecks[0])],
    [...staticChecks.slice(1), "typecheck"].map((name) => step(name)),
    [step("test:scripts")],
    // #1136: alone, after the parallel script tests (#859).
    [step("test:latency-startup")],
    tests,
    mutations,
    [step("build")],
    [step("check:bundle")],
  ];
  for (const group of groups) {
    const limit = group === mutations ? 1 : group === tests ? testConcurrency : concurrency;
    if (!(await runSteps(group, limit, execute))) return false;
  }
  return true;
}

if (import.meta.main) {
  const concurrency = verificationConcurrency(process.env.VERIFY_CONCURRENCY);
  const testConcurrency = Number(process.env.VERIFY_TEST_CONCURRENCY ?? 1);
  console.log(`verify: concurrency ${concurrency}`);
  console.log(`verify: test concurrency ${testConcurrency}`);
  process.exitCode = (await verify(dirname(dirname(fileURLToPath(import.meta.url))), concurrency, testConcurrency))
    ? 0
    : 1;
}
