import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const ROOMS = "packages/domain/src/modules/rooms/";
const SOURCE = /\.(ts|tsx|mts|js|mjs|sql)$/;
// Tests write to the table on purpose (the trigger test tries an update) and are not a path of the product.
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
  return ["apps", "packages", "rust", "scripts"]
    .flatMap((dir) => sourceFiles(join(ROOT, dir)))
    .filter((path) => pattern.test(readFileSync(path, "utf8")))
    .map((path) => relative(ROOT, path).split(sep).join("/"))
    .filter((path) => !path.startsWith("packages/domain/migrations/"))
    .sort();
}

// fails if: some code writes to the log of the Room without appendEvent, which breaks the order everyone sees
it("only appendEvent inserts into room_event, and nothing updates or deletes an event (ADR-0010)", () => {
  expect(filesMatching(/\.insert\(\s*roomEvent\b|insert\s+into\s+"?room_event\b/i)).toEqual([`${ROOMS}rooms.repo.ts`]);
  expect(filesMatching(/\binsertEvent\(/)).toEqual([`${ROOMS}append-event.ts`, `${ROOMS}rooms.repo.ts`]);
  expect(filesMatching(/\.(update|delete)\(\s*roomEvent\b|(update|delete\s+from|truncate)\s+"?room_event\b/i)).toEqual(
    [],
  );
});
