import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const web = join(repoRoot, "apps/web");

// fails if: the root .env, whose example sets NODE_ENV=development, turns `vite build` into React's development build
// (#455): a third bigger, with StrictMode running every effect twice, and every local measure taken on it.
test("the web builds in production mode beside a root .env with NODE_ENV=development", (t) => {
  // A copy of the repository's shape, with the example as its root .env, so the real .env is never touched.
  const root = mkdtempSync(join(tmpdir(), "web-build-mode-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const copy = join(root, "apps/web");
  mkdirSync(copy, { recursive: true });
  copyFileSync(join(repoRoot, ".env.example"), join(root, ".env"));
  copyFileSync(join(repoRoot, "tsconfig.base.json"), join(root, "tsconfig.base.json"));
  symlinkSync(join(repoRoot, "node_modules"), join(root, "node_modules"));
  for (const file of [
    "vite.config.ts",
    "bundle-budget.json",
    "index.html",
    "package.json",
    "tsconfig.json",
    "components.json",
  ]) {
    copyFileSync(join(web, file), join(copy, file));
  }
  for (const dir of ["src", "build", "public", "node_modules"]) symlinkSync(join(web, dir), join(copy, dir));
  const { NODE_ENV: _, ...env } = process.env;

  const build = spawnSync(process.execPath, [join(copy, "node_modules/vite/bin/vite.js"), "build"], {
    cwd: copy,
    env,
    encoding: "utf8",
  });

  assert.equal(build.status, 0, build.stderr);
  const assets = join(copy, "dist/assets");
  const scripts = readdirSync(assets).filter((file) => file.endsWith(".js"));
  assert.notDeepEqual(scripts, []);
  const developmentBuilds = scripts.filter((file) =>
    readFileSync(join(assets, file), "utf8").includes("Download the React DevTools"),
  );
  assert.deepEqual(developmentBuilds, []);
});
