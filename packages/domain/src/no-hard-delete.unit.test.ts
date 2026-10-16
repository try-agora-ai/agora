import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { expect, it } from "vitest";
import * as schema from "./schema.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SOURCE = /\.(ts|tsx|mts|js|mjs|sql)$/;
// Tests clean their databases on purpose and are not a path of the product; applied migrations never change.
const TEST = /\.test\.(ts|tsx)$/;
const MIGRATIONS = "packages/domain/migrations/";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return SOURCE.test(entry.name) && !TEST.test(entry.name) ? [path] : [];
  });
}

const tables = Object.entries(schema).flatMap(([exportName, value]) =>
  is(value, PgTable) ? [{ exportName, sqlName: getTableConfig(value).name }] : [],
);

/** The product files that delete rows of a table of the schema, through Drizzle or in SQL. */
function filesDeletingRows(): string[] {
  const drizzle = new RegExp(`\\.delete\\(\\s*(${tables.map((table) => table.exportName).join("|")})\\b`);
  const sql = new RegExp(`delete\\s+from\\s+"?(${tables.map((table) => table.sqlName).join("|")})\\b`, "i");
  return ["apps", "packages", "scripts"]
    .flatMap((dir) => sourceFiles(join(ROOT, dir)))
    .filter((path) => {
      const text = readFileSync(path, "utf8");
      return drizzle.test(text) || sql.test(text);
    })
    .map((path) => relative(ROOT, path).split(sep).join("/"))
    .filter((path) => !path.startsWith(MIGRATIONS))
    .sort();
}

// fails if: some code deletes a row of a product table instead of marking it, which loses the record (ADR-0024)
it("no product code deletes rows of a table of the schema: data is marked, never deleted (ADR-0024)", () => {
  expect(tables.map((table) => table.sqlName)).toContain("room_member");
  expect(filesDeletingRows()).toEqual([]);
});
