import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const RUNS = "packages/domain/src/modules/runs/";
const SOURCE = /\.(ts|tsx|mts|js|mjs)$/;
// Tests write agents' messages to set up a scene; they are not a path of the product.
const TEST = /\.test\.(ts|tsx)$/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return SOURCE.test(entry.name) && !TEST.test(entry.name) ? [path] : [];
  });
}

/** The files of the product whose text matches `pattern`, relative to the repository. */
function filesMatching(pattern: RegExp): string[] {
  return ["apps", "packages"]
    .flatMap((dir) => sourceFiles(join(ROOT, dir)))
    .filter((path) => pattern.test(readFileSync(path, "utf8")))
    .map((path) => relative(ROOT, path).split(sep).join("/"))
    .sort();
}

// fails if: some code writes an event as an agent without the gate in between (#19, item 3); #386 (E11 of epic #4):
// the request for an approval is the second writer, and asks the gate as the post does
it.each(["post-run-reply.ts", "request-approval.ts"])(
  "only postRunReply and requestApproval write an event as an agent, and %s asks checkBeforePost before it writes",
  (file) => {
    expect(filesMatching(/author:\s*\{\s*type:\s*"agent"/)).toEqual([
      `${RUNS}post-run-reply.ts`,
      `${RUNS}request-approval.ts`,
    ]);
    const source = readFileSync(join(ROOT, RUNS, file), "utf8");
    const gate = source.indexOf("checkBeforePost(run");
    const write = source.indexOf('author: { type: "agent"');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(write);
  },
);
