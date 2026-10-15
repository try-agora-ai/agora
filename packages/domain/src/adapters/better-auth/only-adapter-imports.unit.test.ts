import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const ADAPTER = "packages/domain/src/adapters/better-auth/";
const SOURCE = /\.(ts|tsx|mts|js|mjs)$/;
const LIBRARY = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](better-auth|@better-auth\/[^"']+)(?:\/[^"']*)?["']/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return SOURCE.test(entry.name) ? [path] : [];
  });
}

/** Files of apps/, packages/, scripts/ and tests/ that import Better Auth, relative to the repository. */
function filesImportingBetterAuth(root: string): string[] {
  return ["apps", "packages", "scripts", "tests"]
    .flatMap((dir) => sourceFiles(join(root, dir)))
    .filter((path) => LIBRARY.test(readFileSync(path, "utf8")))
    .map((path) => relative(root, path).split(sep).join("/"));
}

// fails if: code outside the adapter imports Better Auth, so swapping the library would touch more than one folder
it("only adapters/better-auth imports Better Auth (ADR-0020)", () => {
  const outside = filesImportingBetterAuth(ROOT).filter((path) => !path.startsWith(ADAPTER));

  expect(outside).toEqual([]);
});
