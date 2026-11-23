import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkBundle } from "./check-bundle.mjs";
import { githubJobs } from "./ci-matrix.mjs";
import { fullPlan } from "./ci-plan.mjs";

function fixture(t, files, manifest) {
  const out = execFileSync("/usr/bin/mktemp", ["-d", "-t", "bundle-test.XXXXXX"], { encoding: "utf8" }).trim();
  t.after(() => rmSync(out, { recursive: true, force: true }));
  mkdirSync(join(out, ".vite"));
  writeFileSync(join(out, ".vite/manifest.json"), JSON.stringify(manifest));
  for (const [name, source] of Object.entries(files)) writeFileSync(join(out, name), source);
  return out;
}

// A reproducible, poorly compressible JavaScript string, below the minified limit.
const large = `const payload="${createHash("shake256", { outputLength: 120_000 }).update("bundle fixture").digest("hex")}";`;

// fails if: moving heavy code into a static dependency bypasses the entry's gzip budget
// (each chunk is below 180 kB gzip, but the browser needs both before the first render).
test("the initial budget counts every static import once, including cycles", (t) => {
  const out = fixture(
    t,
    { "entry.js": large, "shared.js": large },
    {
      "index.html": { file: "entry.js", isEntry: true, imports: ["shared", "shared"] },
      shared: { file: "shared.js", imports: ["index.html"] },
    },
  );
  const result = checkBundle(out);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /initial.*entry\.js.*shared\.js.*\d+\.\d+ kB gzip.*180\.00 kB/);
});

// fails if: a lazy chunk exceeds the minified ceiling, even when it compresses well
test("a lazy chunk above 500 kB fails with its name, size and ceiling", (t) => {
  const out = fixture(
    t,
    { "entry.js": "export {};", "lazy.js": "x".repeat(500_001) },
    {
      "index.html": { file: "entry.js", isEntry: true, dynamicImports: ["lazy"] },
      lazy: { file: "lazy.js" },
    },
  );
  assert.deepEqual(checkBundle(out).problems, ["lazy.js: 500.00 kB minified (limit 500.00 kB)"]);
});

// fails if: the gzip ceiling only covers the initial graph and lets a heavy lazy chunk through
test("a lazy chunk above 180 kB gzip fails even below 500 kB minified", (t) => {
  const out = fixture(
    t,
    { "entry.js": "export {};", "lazy.js": large + large.slice(0, 110_000) },
    {
      "index.html": { file: "entry.js", isEntry: true, dynamicImports: ["lazy"] },
      lazy: { file: "lazy.js" },
    },
  );
  const result = checkBundle(out);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /lazy\.js: \d+\.\d+ kB gzip \(limit 180\.00 kB\)/);
});

// #1215 (ADR-0074, ADR-0138): the LiveKit client is one module of 532 kB minified, loaded only when someone joins a
// call; its chunk alone may reach 560 kB minified, and only while it stays out of the initial load.
const livekit = (bytes) => `const livekit="${"x".repeat(bytes - 17)}";`;

// fails if: the named exception does not let the on-demand LiveKit chunk through, or lets it through above its own ceiling
test("the on-demand livekit-client chunk takes its own ceiling of 560 kB minified", (t) => {
  for (const [bytes, problems] of [
    [532_000, []],
    [560_001, ["livekit-client-abc.js: 560.00 kB minified (limit 560.00 kB)"]],
  ]) {
    const out = fixture(
      t,
      { "entry.js": "export {};", "livekit-client-abc.js": livekit(bytes) },
      {
        "index.html": { file: "entry.js", isEntry: true, dynamicImports: ["_livekit"] },
        _livekit: { file: "livekit-client-abc.js", name: "livekit-client" },
      },
    );
    assert.deepEqual(checkBundle(out).problems, problems);
  }
});

// fails if: the LiveKit chunk keeps its exception after a static import pulls it into the first load
test("the livekit-client exception does not hold for a chunk in the initial load", (t) => {
  const out = fixture(
    t,
    { "entry.js": "export {};", "livekit-client-abc.js": livekit(532_000) },
    {
      "index.html": { file: "entry.js", isEntry: true, imports: ["_livekit"] },
      _livekit: { file: "livekit-client-abc.js", name: "livekit-client" },
    },
  );
  assert.deepEqual(checkBundle(out).problems, [
    "livekit-client-abc.js: 532.00 kB minified (limit 500.00 kB)",
    "livekit-client-abc.js: in the initial load of index.html; its ceiling of 560.00 kB holds only on demand",
  ]);
});

// fails if: another chunk borrows the LiveKit ceiling
test("a chunk of another name keeps the 500 kB ceiling", (t) => {
  const out = fixture(
    t,
    { "entry.js": "export {};", "lazy.js": livekit(532_000) },
    {
      "index.html": { file: "entry.js", isEntry: true, dynamicImports: ["lazy"] },
      lazy: { file: "lazy.js", name: "lazy" },
    },
  );
  assert.deepEqual(checkBundle(out).problems, ["lazy.js: 532.00 kB minified (limit 500.00 kB)"]);
});

// fails if: React development code in any chunk, including a lazy one, passes the gate
test("React development markers fail in every chunk", (t) => {
  const out = fixture(
    t,
    { "entry.js": "export {};", "lazy.js": 'console.info("Download the React DevTools");' },
    {
      "index.html": { file: "entry.js", isEntry: true, dynamicImports: ["lazy"] },
      lazy: { file: "lazy.js" },
    },
  );
  assert.deepEqual(checkBundle(out).problems, [
    "lazy.js: React development build detected (Download the React DevTools)",
  ]);
});

// fails if: the checker silently succeeds on a manifest with no application entry
test("a manifest without an entry fails closed", (t) => {
  const out = fixture(t, { "lazy.js": "export {};" }, { lazy: { file: "lazy.js" } });
  assert.deepEqual(checkBundle(out).problems, ["No JavaScript entry found in .vite/manifest.json"]);
});

// fails if: shared imports are counted twice, lazy code counts as initial, or the minified ceiling is exclusive
test("a production build within the budgets passes, including a chunk exactly at 500 kB", (t) => {
  const out = fixture(
    t,
    { "entry.js": "export {};", "shared.js": "export {};", "lazy.js": "x".repeat(500_000) },
    {
      "index.html": { file: "entry.js", isEntry: true, imports: ["shared", "shared"], dynamicImports: ["lazy"] },
      shared: { file: "shared.js", imports: ["index.html"] },
      lazy: { file: "lazy.js" },
    },
  );
  assert.deepEqual(checkBundle(out).problems, []);
  assert.match(checkBundle(out).lines.at(-1), /^initial entry\.js \+ shared\.js: 0\.06 kB gzip/);
});

// fails if: the CLI prints a violation but exits successfully, so verify accepts the regression
test("the CLI exits unsuccessfully on a rejected build", (t) => {
  const out = fixture(
    t,
    { "entry.js": 'console.info("Download the React DevTools");' },
    {
      "index.html": { file: "entry.js", isEntry: true },
    },
  );
  const run = spawnSync(process.execPath, [new URL("./check-bundle.mjs", import.meta.url).pathname, out], {
    encoding: "utf8",
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /entry\.js: React development build detected/);
});

// fails if: a budget violation tells the developer the size without explaining how to reduce it
test("the CLI explains route splitting, lazy imports and the chunk report on a size violation", (t) => {
  const out = fixture(
    t,
    { "entry.js": "x".repeat(500_001) },
    {
      "index.html": { file: "entry.js", isEntry: true },
    },
  );
  const run = spawnSync(process.execPath, [new URL("./check-bundle.mjs", import.meta.url).pathname, out], {
    encoding: "utf8",
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Split.*route/);
  assert.match(run.stderr, /heavy import.*lazy/);
  assert.match(run.stderr, /chunk report/);
});

// fails if: the command is missing, builds React development code or rejects the current production output
test("check:bundle builds the current web in production and passes", () => {
  const run = spawnSync("bun", ["run", "check:bundle"], {
    encoding: "utf8",
    env: { ...process.env, NODE_ENV: "development" },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /initial .*180\.00 kB/);
  assert.match(run.stdout, /check:bundle: 0 problem\(s\)/);
});

// fails if: the locally runnable budget gate is detached from verify or CI
test("verify and CI run the budget gate", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts.verify, "bun run check:node && node scripts/verify.mjs");
  assert.match(readFileSync(new URL("./verify.mjs", import.meta.url), "utf8"), /step\("check:bundle"\)/);
  // #1084: CI runs the jobs of ci-matrix.mjs, whose build job carries the gate.
  assert.match(
    readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"),
    /run: node scripts\/ci-matrix\.mjs/,
  );
  const build = githubJobs(fullPlan(fileURLToPath(new URL("../", import.meta.url)))).checks.find(
    ({ name }) => name === "build",
  );
  assert.equal(build.command, "bun run build && bun run check:bundle");
});

// fails if: Vite's advisory limit stops matching the enforced minified ceiling
test("Vite warns at the versioned minified ceiling", (t) => {
  const out = fixture(
    t,
    {
      "vite.config.ts": readFileSync(new URL("../apps/web/vite.config.ts", import.meta.url), "utf8"),
      "bundle-budget.json": JSON.stringify({ chunkBytes: 123_000 }),
    },
    {},
  );
  symlinkSync(new URL("../apps/web/node_modules", import.meta.url).pathname, join(out, "node_modules"));
  // #679: the configuration builds app.html with a plugin of its own, beside it.
  mkdirSync(join(out, "build"));
  writeFileSync(
    join(out, "build/app-html.ts"),
    readFileSync(new URL("../apps/web/build/app-html.ts", import.meta.url), "utf8"),
  );
  const run = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import {resolveConfig} from "vite";
    const config = await resolveConfig({configFile: ${JSON.stringify(join(out, "vite.config.ts"))}}, "build");
    console.log("chunk-limit:" + config.build.chunkSizeWarningLimit);
  `,
    ],
    { cwd: new URL("../apps/web", import.meta.url), encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /chunk-limit:123\n/);
});
