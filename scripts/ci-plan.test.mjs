import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ciPlan, fullPlan, touchesCompose } from "./ci-plan.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const names = (files) => ciPlan(files, root).map(({ name }) => name);
const ALWAYS = ["install", "audit", "static", "typecheck", "test:scripts", "test:mutation:changed"];
const has = (files, ...expected) => {
  const selected = names(files);
  for (const name of expected) assert.ok(selected.includes(name), `${files} must select ${name}: ${selected}`);
};
const lacks = (files, ...unexpected) => {
  const selected = names(files);
  for (const name of unexpected) assert.ok(!selected.includes(name), `${files} must skip ${name}: ${selected}`);
};
const HEAVY = ["build", "images", "e2e", "rust", "architecture"];

// fails if: a pull request can skip a step that catches what it did not touch: lint of an untouched file (#743), a
// script test broken by the web (#722)
test("every diff runs lint, types, script tests and diff mutation", () => {
  for (const files of [["docs/REVIEW.md"], ["scripts/verify.mjs"], ["apps/web/src/App.tsx"], ["rust/Cargo.toml"]]) {
    has(files, ...ALWAYS);
  }
  const lint = ciPlan(["docs/REVIEW.md"], root)
    .find(({ name }) => name === "static")
    .command.join(" ");
  assert.match(lint, /bun run lint/);
});

// fails if: a documentation diff pays for package tests, a build, images or e2e
test("a documents-only diff takes the light path", () => {
  assert.deepEqual(names(["docs/REVIEW.md", "README.md", "apps/web/AGENTS.md", "plans/x.md"]), ALWAYS);
});

// fails if: a change in the app does not reach the journeys (#742 broke room-viva, fixed by #746)
test("a change in any app or package selects e2e and images", () => {
  for (const file of ["apps/web/src/App.tsx", "apps/api/src/deps.ts", "packages/domain/src/x.ts"]) {
    has([file], "e2e", "images", "build");
  }
  has(["rust/crates/core/src/index.rs"], "rust", "e2e", "images");
});

// fails if: a package's dependents keep their old tests: the web imports the API and the contracts (#665, #718, #642)
test("a change selects the tests of everything that depends on it, transitively", () => {
  has(["apps/api/src/routes/rooms.dto.ts"], "test apps/api", "test apps/web");
  has(
    ["packages/domain/src/modules/runs/post-run-reply.ts"],
    "test packages/domain",
    "test apps/api",
    "test apps/connectors",
    "test apps/run-worker",
    "test apps/web",
  );
  has(
    ["packages/contracts/src/tools.ts"],
    "test packages/contracts",
    "test packages/domain",
    "test apps/api",
    "test apps/web",
  );
  has(["packages/telemetry/src/index.ts"], "test packages/telemetry", "test apps/api", "test apps/run-worker");
  lacks(["apps/web/src/App.tsx"], "test apps/api", "test packages/domain");
});

// fails if: every Markdown file counts as a document: the worker's usage guide goes into its image (#779, #795)
test("Markdown the app ships is not a document", () => {
  has(["apps/run-worker/help/agents.md"], "test apps/run-worker", "images", "e2e");
  has(["apps/run-worker/help/README.md"], "test apps/run-worker", "images", "e2e");
  has(["packages/domain/src/prompts/system.md"], "test packages/domain");
});

// fails if: a path no rule knows is treated as harmless
test("a path no rule knows, and an empty diff, select everything", () => {
  const full = fullPlan(root).map(({ name }) => name);
  for (const files of [[], ["tests/global-setup.ts"], ["package.json"], ["bun.lock"], [".env.example"], ["new/x"]]) {
    assert.deepEqual(names(files), full, `${files}`);
  }
  has([], ...HEAVY, ...ALWAYS, "check:bundle", "test apps/web", "test packages/telemetry");
});

// fails if: a change limited to tests pays for the journeys, or to a spec for all of them
test("tests select only what they exercise", () => {
  const webTest = names(["apps/web/src/App.test.tsx"]);
  assert.ok(webTest.includes("test apps/web"));
  lacks(["apps/web/src/App.test.tsx"], ...HEAVY);
  lacks(["apps/api/src/x.int.test.ts"], "test apps/web");
  const [e2e] = ciPlan(["e2e/room-viva.spec.ts"], root).filter(({ name }) => name === "e2e");
  assert.deepEqual(e2e.command, ["bun", "run", "test:e2e", "room-viva.spec.ts"]);
  lacks(["e2e/room-viva.spec.ts"], "build", "images");
  lacks(["e2e/gone-long-ago.spec.ts"], "e2e");
  const shared = ciPlan(["e2e/room-viva.spec.ts", "e2e/support/stack.ts"], root).find(({ name }) => name === "e2e");
  assert.deepEqual(shared.command, ["bun", "run", "test:e2e"], "a shared helper reaches every journey");
  const spec = ciPlan(["e2e/support/stack.ts", "e2e/room-viva.spec.ts"], root).find(({ name }) => name === "e2e");
  assert.deepEqual(spec.command, ["bun", "run", "test:e2e"], "the order of the files does not matter");
});

// fails if: images or the architecture model run for what cannot change them, or not for what can
test("images and the architecture model follow their own files", () => {
  for (const file of ["apps/web/Dockerfile", "rust/crates/core/Dockerfile", "scripts/smoke-images.sh"]) {
    has([file], "images");
    lacks([file], "e2e", "build");
  }
  has(["scripts/copy-package-closure.mjs"], "images");
  has(["architecture/model.c4"], "architecture");
  lacks(["architecture/model.c4"], "e2e", "images");
  lacks(["scripts/verify.mjs", ".github/workflows/ci.yml", "e2e/quarantine.txt"], ...HEAVY);
});

// fails if: a compose change is tested on the shared infrastructure, which does not have it
test("only compose and docker/ ask for infrastructure of their own", () => {
  assert.equal(touchesCompose(["compose.yaml"]), true);
  assert.equal(touchesCompose(["docker/postgres/init.sql", "docs/x.md"]), true);
  assert.equal(touchesCompose(["apps/web/compose.yaml", "docs/compose.yaml"]), false);
});
