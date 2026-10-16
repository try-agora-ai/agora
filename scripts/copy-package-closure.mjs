// Copies packages and every package they need at run time, as installed, into <out-dir>/node_modules, as files and
// in a flat layout. The API image runs pg from there, outside the bundle, so the pg instrumentation can patch it
// as it loads (ADR-0032).
//
//   node scripts/copy-package-closure.mjs <from-dir> <out-dir> <package...>
//
// <from-dir> is where the packages are resolved from (the workspace package that depends on them).
import { cpSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The installed folder of `name` as Node finds it from `fromDir`, following links, or undefined. */
function findPackage(fromDir, name) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) return undefined;
  }
}

/**
 * Package name → installed folder, for `names` and what they depend on. Optional and peer dependencies come along
 * when installed. Two versions of one package cannot share a flat folder: that is an error, not a silent pick.
 */
export function packageClosure(fromDir, names) {
  const found = new Map();
  const queue = names.map((name) => ({ from: resolve(fromDir), name, optional: false }));
  while (queue.length > 0) {
    const { from, name, optional } = queue.shift();
    const dir = findPackage(from, name);
    if (dir === undefined) {
      if (optional) continue;
      throw new Error(`${name} is not installed where ${from} looks for it; run bun install`);
    }
    if (found.has(name)) {
      if (found.get(name) !== dir) throw new Error(`two versions of ${name}: ${found.get(name)} and ${dir}`);
      continue;
    }
    found.set(name, dir);
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      queue.push({ from: dir, name: dependency, optional: false });
    }
    for (const dependency of Object.keys({ ...manifest.optionalDependencies, ...manifest.peerDependencies })) {
      queue.push({ from: dir, name: dependency, optional: true });
    }
  }
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [fromDir, outDir, ...names] = process.argv.slice(2);
  if (fromDir === undefined || outDir === undefined || names.length === 0) {
    console.error("usage: node scripts/copy-package-closure.mjs <from-dir> <out-dir> <package...>");
    process.exit(2);
  }
  for (const [name, dir] of packageClosure(fromDir, names)) {
    cpSync(dir, join(outDir, "node_modules", name), { recursive: true, dereference: true });
  }
}
