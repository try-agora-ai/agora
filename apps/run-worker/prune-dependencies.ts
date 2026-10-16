// Keeps in the image's node_modules only what the bundled worker loads at run time: @temporalio/* and what they
// depend on (#18, item 14). The rest of the worker's dependencies is inside the bundle already.
//
//   node prune-dependencies.ts <repository root> <package dir>…
//
// Bun's isolated layout: each package lives in `node_modules/.bun/<entry>/node_modules/<name>`, and its dependencies
// are links beside it in the same `node_modules`. The entries reached from the given packages are kept.
import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join, relative, sep } from "node:path";

const [root, ...starts] = process.argv.slice(2);
if (!root || starts.length === 0) throw new Error("usage: node prune-dependencies.ts <root> <package dir>…");
const store = join(realpathSync(root), "node_modules", ".bun");

/** `<store>/<entry>/node_modules/…` → `<entry>`. */
const entryOf = (path: string): string => {
  const entry = relative(store, path).split(sep)[0];
  if (!entry || entry.startsWith("..")) throw new Error(`not in Bun's store: ${path}`);
  return entry;
};

/** The links beside a package in its entry's node_modules, scoped names included. */
function linksBeside(entry: string): string[] {
  const dir = join(store, entry, "node_modules");
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name.startsWith("@")) return readdirSync(path).map((scoped) => join(path, scoped));
    return name === ".bin" ? [] : [path];
  });
}

const kept = new Set<string>();
const pending = starts.map((start) => realpathSync(start));
for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
  const entry = entryOf(path);
  if (kept.has(entry)) continue;
  kept.add(entry);
  for (const link of linksBeside(entry)) {
    if (lstatSync(link).isSymbolicLink()) pending.push(realpathSync(link));
  }
}

let removed = 0;
for (const entry of readdirSync(store)) {
  // `.bun/node_modules` holds the links Bun hoists for tools; nothing of the worker reads it.
  if (kept.has(entry)) continue;
  rmSync(join(store, entry), { recursive: true, force: true });
  removed += 1;
}
process.stdout.write(`prune-dependencies: kept ${kept.size} packages, removed ${removed}\n`);
