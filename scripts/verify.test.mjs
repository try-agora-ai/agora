import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import * as verification from "./verify.mjs";

// fails if: verify still bypasses the bounded executor
test("verify invokes the executor", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts.verify, "bun run check:node && node scripts/verify.mjs");
});

function fixture(t) {
  const root = execFileSync("/usr/bin/mktemp", ["-d"], { encoding: "utf8" }).trim();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["apps/*", "packages/*"] } }));
  for (const [directory, name] of [
    ["apps", "one"],
    ["packages", "two"],
    ["packages", "without-tests"],
  ]) {
    mkdirSync(join(root, directory, name), { recursive: true });
    writeFileSync(
      join(root, directory, name, "package.json"),
      JSON.stringify({
        name,
        scripts: name === "without-tests" ? {} : { test: "unused" },
      }),
    );
  }
  writeFileSync(
    join(root, "bun"),
    `#!/usr/bin/env node
    const args = process.argv.slice(2);
    console.log('args:' + JSON.stringify(args));
    if (args.includes(process.env.FAIL_STEP)) { console.error('fake failure'); process.exit(7); }
  `,
    { mode: 0o755 },
  );
  return (fail = "", cli = false, limit = "2", testLimit) =>
    spawnSync(
      process.execPath,
      cli
        ? [new URL("./verify.mjs", import.meta.url).pathname]
        : [
            "--input-type=module",
            "-e",
            `
    import { verify } from ${JSON.stringify(new URL("./verify.mjs", import.meta.url).href)};
    process.exitCode = await verify(${JSON.stringify(root)}, 2) ? 0 : 1;
  `,
          ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${root}:${process.env.PATH}`,
          FAIL_STEP: fail,
          VERIFY_CONCURRENCY: limit,
          VERIFY_TEST_CONCURRENCY: testLimit,
        },
      },
    );
}

// fails if: a legacy gate or workspace disappears, or mutation/build/bundle run before their prerequisites
test("verify preserves every gate and orders dependent phases", (t) => {
  const result = fixture(t)();
  assert.equal(result.status, 0, result.stderr);
  const names = [...result.stdout.matchAll(/^== (.+)$/gm)].map((match) => match[1]);
  assert.equal(names[0], "check:node");
  assert.deepEqual(names.slice(1, 15).sort(), [
    "check:agents",
    "check:boundaries",
    "check:core-schemas",
    "check:deps",
    "check:docs",
    "check:dust",
    "check:fake-api-reads",
    "check:glossary",
    "check:patterns",
    "check:skills",
    "check:tokens",
    "check:unused",
    "lint",
    "typecheck",
  ]);
  assert.equal(names[15], "test:scripts");
  // #1136: the latency lab's start-up proof runs alone, after the parallel script tests.
  assert.equal(names[16], "test:latency-startup");
  assert.deepEqual(names.slice(17, 19).sort(), ["test one", "test two"]);
  assert.deepEqual(names.slice(19), ["test:mutation:changed", "build", "check:bundle"]);
  assert.match(result.stdout, /args:\["run","--filter","one","test"\]/);
  assert.match(result.stdout, /args:\["run","--filter","two","test"\]/);
});

// fails if: any failed phase still permits dependent phases or returns a zero exit status
test("verify stops after any failed phase and keeps the diagnostic", (t) => {
  const run = fixture(t);
  for (const fail of [
    "check:node",
    "lint",
    "test:scripts",
    "test:latency-startup",
    "one",
    "test:mutation:changed",
    "build",
    "check:bundle",
  ]) {
    const result = run(fail);
    assert.equal(result.status, 1, fail);
    assert.match(result.stdout, /fake failure/);
    if (fail !== "check:bundle") assert.doesNotMatch(result.stdout, /^== check:bundle$/m);
    if (fail === "test:mutation:changed") assert.doesNotMatch(result.stdout, /^== build$/m);
    if (["check:node", "lint", "test:scripts", "test:latency-startup"].includes(fail)) {
      assert.doesNotMatch(result.stdout, /^== test one$/m);
    }
  }
});

// fails if: the shared machine defaults above half its CPUs or the override is ignored
test("concurrency defaults to half the CPUs with a minimum of one and accepts an override", () => {
  assert.equal(typeof verification.verificationConcurrency, "function");
  assert.equal(verification.verificationConcurrency(undefined, 16), 8);
  assert.equal(verification.verificationConcurrency(undefined, 3), 1);
  assert.equal(verification.verificationConcurrency(undefined, 1), 1);
  assert.equal(verification.verificationConcurrency("2", 16), 2);
});

// fails if: workspace tests inherit the light-phase limit, ignore their override, or overlap mutations
test("workspace tests default to serial execution while light checks stay parallel", async () => {
  for (const [limit, expected] of [
    [undefined, 1],
    [2, 2],
  ]) {
    const active = { light: 0, tests: 0, mutations: 0 },
      peak = { light: 0, tests: 0, mutations: 0 };
    assert.equal(
      await verification.verify(new URL("../", import.meta.url).pathname, 2, limit, async (step) => {
        if (step.name === "test:mutation:changed")
          assert.deepEqual({ ...active }, { light: 0, tests: 0, mutations: 0 });
        assert.equal(active.mutations, 0);
        const phase =
          step.name === "test:mutation:changed" ? "mutations" : step.name.startsWith("test ") ? "tests" : "light";
        peak[phase] = Math.max(peak[phase], ++active[phase]);
        await Promise.resolve();
        active[phase]--;
        return { code: 0, output: "" };
      }),
      true,
    );
    assert.deepEqual(peak, { light: 2, tests: expected, mutations: 1 });
  }
});

// fails if: the entry point ignores VERIFY_CONCURRENCY or a limit skips all gates
test("the CLI reads and validates the concurrency override", (t) => {
  const run = fixture(t);
  const success = run("", true);
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /verify: concurrency 2\n/);
  const failure = run("test:scripts", true);
  assert.equal(failure.status, 1);
  assert.match(failure.stdout, /fake failure/);
  const invalid = run("", true, "0");
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /positive integer/);
  assert.doesNotMatch(invalid.stdout, /^== /m);
});

// fails if: the CLI ignores or accepts an invalid workspace-test override
test("the CLI reads and validates VERIFY_TEST_CONCURRENCY", (t) => {
  const run = fixture(t);
  assert.match(run("", true).stdout, /verify: test concurrency 1\n/);
  const parallel = run("", true, "2", "3");
  assert.equal(parallel.status, 0, parallel.stderr);
  assert.match(parallel.stdout, /verify: test concurrency 3\n/);
  const invalid = run("", true, "2", "0");
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /positive integer/);
});
