import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./ci-playwright-deps.sh", import.meta.url));

let home;
let bin;
let deps;
let conf;
let calls;

/** Fakes of the commands the script runs: each one appends its name and arguments to the log. */
function fake(name, body = "") {
  writeFileSync(join(bin, name), `#!/usr/bin/env bash\necho "${name} $*" >> "$CALLS"\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ci-playwright-deps-"));
  bin = join(home, "bin");
  deps = join(home, "deps");
  conf = join(home, "99agora-playwright-deps");
  calls = join(home, "calls");
  mkdirSync(bin);
  writeFileSync(calls, "");
  fake("sudo", 'exec "$@"');
  fake("apt-get", 'exit "$APT_STATUS"');
  fake("dpkg-query", 'printf "%s\\n" "$INSTALLED"');
  // The mirror's download: the packages land in the archive directory that the script's apt configuration names.
  fake(
    "npx",
    'cat "$PLAYWRIGHT_DEPS_APT_CONF" >> "$CALLS"\ntouch "$PLAYWRIGHT_DEPS_DIR/fonts.deb" "$PLAYWRIGHT_DEPS_DIR/lock"',
  );
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(args, env = {}) {
  const result = spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CALLS: calls,
      APT_STATUS: "0",
      PLAYWRIGHT_DEPS_DIR: deps,
      PLAYWRIGHT_DEPS_APT_CONF: conf,
      ...env,
    },
  });
  return { ...result, calls: readFileSync(calls, "utf8").trim().split("\n").filter(Boolean) };
}

// fails if: a journey's run reaches the apt mirror although the cache of its runner image holds the packages (#1180)
test("with the cached packages, the install never reaches the mirror", () => {
  mkdirSync(deps);
  writeFileSync(join(deps, ".seeded"), "");
  writeFileSync(join(deps, "fonts.deb"), "");
  const { status, calls: made } = run(["install"]);
  assert.equal(status, 0);
  assert.deepEqual(made, [
    `sudo apt-get install -y --no-install-recommends --no-download -o Dir::Cache::Archives=${deps}/ ${deps}/fonts.deb`,
    `apt-get install -y --no-install-recommends --no-download -o Dir::Cache::Archives=${deps}/ ${deps}/fonts.deb`,
  ]);
});

// fails if: a cache that does not fit the runner leaves the journeys without fonts instead of installing them (#1180)
test("when the cached packages do not install, they come from the mirror and replace the cache", () => {
  mkdirSync(deps);
  writeFileSync(join(deps, ".seeded"), "");
  writeFileSync(join(deps, "stale.deb"), "");
  const { status, stdout, calls: made } = run(["install"], { APT_STATUS: "100" });
  assert.equal(status, 0);
  assert.match(stdout, /::warning::/);
  assert.ok(made.includes("npx playwright install-deps chromium-headless-shell"), made.join("\n"));
  assert.deepEqual(readdirSync(deps).sort(), [".seeded", "fonts.deb"]);
});

// fails if: an image that already has every package seeds an empty cache, and every later run of it reaches the
// mirror again (#1180)
test("a seeded cache without any .deb installs nothing and never reaches the mirror", () => {
  mkdirSync(deps);
  writeFileSync(join(deps, ".seeded"), "");
  const { status, calls: made } = run(["install"]);
  assert.equal(status, 0);
  assert.deepEqual(made, []);
});

// fails if: a cache whose seeding never finished passes as seeded, so the packages it lacks are never installed (#1180)
test("a cache without the seeded mark comes from the mirror", () => {
  mkdirSync(deps);
  writeFileSync(join(deps, "partial.deb"), "");
  const { status, calls: made } = run(["install"]);
  assert.equal(status, 0);
  assert.ok(made.includes("npx playwright install-deps chromium-headless-shell"), made.join("\n"));
});

// fails if: the first run of a runner image does not keep what apt downloads, so the cache is never seeded, or leaves
// apt's download directory configured for the rest of the job (#1180)
test("without a cache, apt keeps the downloads in the cache directory, and the configuration goes away", () => {
  const { status, calls: made } = run(["install"]);
  assert.equal(status, 0);
  assert.ok(made.includes(`Dir::Cache::Archives "${deps}/";`), made.join("\n"));
  assert.ok(made.includes('APT::Keep-Downloaded-Packages "true";'), made.join("\n"));
  assert.ok(!made.some((call) => call.startsWith("sudo apt-get install")), "an empty cache has nothing to install");
  assert.deepEqual(readdirSync(deps).sort(), [".seeded", "fonts.deb"]);
  assert.equal(existsSync(conf), false);
});

// fails if: a failed download from the mirror passes as installed packages (#1180)
test("a failed download from the mirror fails the step", () => {
  fake("npx", "exit 7");
  const { status } = run(["install"]);
  assert.equal(status, 7);
  assert.equal(existsSync(conf), false);
});

// fails if: the cache of one runner image or Playwright version is installed on another (#1180)
test("the key changes with Playwright's version and with any installed package", () => {
  const key = (version, installed) => run(["key", version], { INSTALLED: installed }).stdout.trim();
  const base = key("1.64.1", "libnss3\t2:3.98-1ubuntu0.3");
  assert.match(base, /^playwright-deps-1\.64\.1-[0-9a-f]{16}$/);
  assert.equal(key("1.64.1", "libnss3\t2:3.98-1ubuntu0.3"), base);
  assert.notEqual(key("1.65.0", "libnss3\t2:3.98-1ubuntu0.3"), base);
  assert.notEqual(key("1.64.1", "libnss3\t2:3.98-1ubuntu0.4"), base);
});

// fails if: the journeys' job calls apt itself, or installs the packages before restoring their cache or after the
// browser (#1180)
test("the journeys' job installs the system packages from their cache, never through --with-deps", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const e2e = workflow.slice(workflow.indexOf("\n  e2e:\n"), workflow.indexOf("\n  architecture:\n"));
  assert.doesNotMatch(e2e, /--with-deps|apt-get|install-deps/);
  const restore = e2e.indexOf("path: ~/.cache/agora/playwright-deps");
  const install = e2e.indexOf("run: scripts/ci-playwright-deps.sh install");
  const browser = e2e.indexOf("run: npx playwright install --only-shell chromium");
  assert.ok(restore > 0 && restore < install && install < browser, "restore, install and browser are out of order");
  assert.match(e2e, /key: \$\{\{ steps\.deps\.outputs\.key \}\}/);
  assert.match(e2e, /scripts\/ci-playwright-deps\.sh key \$\{\{ steps\.versions\.outputs\.playwright \}\}/);
});
