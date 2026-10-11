import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findBoundaryViolations, relativeImports } from "./check-boundaries.mjs";

const script = fileURLToPath(new URL("./check-boundaries.mjs", import.meta.url));

test("relativeImports finds static, type, re-export, side-effect and dynamic imports, and skips packages", () => {
  const source = [
    'import { a } from "./a.ts";',
    'import type { B } from "../b/index.ts";',
    'export { c } from "./c.ts";',
    'export * from "../d/index.ts";',
    'import "./side-effect.ts";',
    'const e = await import("../e/index.ts");',
    "import {",
    "  f,",
    '} from "../f/internal.ts";',
    'import { sql } from "drizzle-orm";',
  ].join("\n");
  assert.deepEqual(relativeImports(source), [
    "./a.ts",
    "../b/index.ts",
    "./c.ts",
    "../d/index.ts",
    "./side-effect.ts",
    "../e/index.ts",
    "../f/internal.ts",
  ]);
});

// fails if: a module can reach into another module's internals
test("a module importing another module's internal file is reported; through index.ts it passes", () => {
  const problems = findBoundaryViolations([
    { path: "modules/rooms/post-message.ts", source: 'import { canPost } from "../policy/can-post.ts";' },
    { path: "modules/rooms/nested/deep.ts", source: 'import { x } from "../../policy/internal/x.ts";' },
    { path: "modules/rooms/list-rooms.ts", source: 'import { canRead } from "../policy/index.ts";' },
    { path: "modules/rooms/index.ts", source: 'export { postMessage } from "./post-message.ts";' },
    { path: "modules/rooms/nested/own.ts", source: 'import { y } from "../post-message.ts";' },
  ]);
  assert.equal(problems.length, 2);
  assert.match(
    problems[0],
    /^packages\/domain\/src\/modules\/rooms\/post-message\.ts: import "\.\.\/policy\/can-post\.ts": module "rooms" reaches into module "policy"\. Import from "modules\/policy\/index\.ts"/,
  );
  assert.match(problems[1], /modules\/rooms\/nested\/deep\.ts/);
});

// fails if: platform or ports start depending on business modules
test("platform and ports importing a module are reported, even through index.ts", () => {
  const problems = findBoundaryViolations([
    { path: "platform/db/create-db.ts", source: 'import { room } from "../../modules/rooms/index.ts";' },
    { path: "ports/llm.ts", source: 'import type { Run } from "../modules/runs/run.ts";' },
    { path: "platform/clock.ts", source: 'import type { Logger } from "./logger.ts";' },
  ]);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /platform\/ must not import a module\. Move what is shared into platform\//);
  assert.match(problems[1], /ports\/ must not import a module/);
});

test("files outside modules, platform and ports may import module files (schema.ts gathers the tables)", () => {
  const files = [
    { path: "schema.ts", source: 'export * from "./modules/rooms/rooms.schema.ts";' },
    { path: "index.ts", source: 'export { postMessage } from "./modules/rooms/index.ts";' },
    { path: "modules/rooms/post-message.ts", source: 'import type { Deps } from "../../deps.ts";' },
  ];
  assert.deepEqual(findBoundaryViolations(files), []);
});

test("the repository itself is inside the module boundaries", () => {
  const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /check:boundaries: \d+ files/);
});
