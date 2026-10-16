import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const ADAPTER = "packages/domain/src/adapters/pi/";
const SOURCE = /\.(ts|tsx|mts|js|mjs)$/;
const LIBRARY = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']@earendil-works\/[^"']+["']/;

// It holds such imports as text, to show that the lint refuses them in a workflow.
const LINT_PROBE = "apps/run-worker/src/workflow-imports.unit.test.ts";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return SOURCE.test(entry.name) ? [path] : [];
  });
}

// fails if: code outside the adapter imports pi, so swapping the agent loop would touch more than one folder (#18)
it("only adapters/pi imports pi (@earendil-works/*)", () => {
  const outside = ["apps", "packages", "scripts", "tests"]
    .flatMap((dir) => sourceFiles(join(ROOT, dir)))
    .filter((path) => LIBRARY.test(readFileSync(path, "utf8")))
    .map((path) => relative(ROOT, path).split(sep).join("/"))
    .filter((path) => !path.startsWith(ADAPTER) && path !== LINT_PROBE);

  expect(outside).toEqual([]);
});
