import { readdirSync, readFileSync } from "node:fs";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { getTableConfig } from "drizzle-orm/pg-core";
import { expect, it } from "vitest";
import * as schema from "./schema.ts";

// fails if: a table, column, check or index of the Connectors' Drizzle schema differs from what their migrations build,
// which the next `db:generate` would turn into a migration nobody asked for (#709 review)
it("the Connectors' schema described in Drizzle is the one their migrations build", async () => {
  const meta = new URL("../../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const built = JSON.parse(readFileSync(new URL(last, meta), "utf8"));

  expect(await generateMigration(built, generateDrizzleJson(schema, built.id))).toEqual([]);
});

// fails if: an attachment's column takes another kind than the API accepts (#709), which only the type says
it("an attachment's kind is one the API accepts", () => {
  const kind = getTableConfig(schema.messageAttachment).columns.find((column) => column.name === "kind");

  expect(kind?.enumValues).toEqual(["png", "jpg", "gif", "webp", "pdf", "txt", "md", "csv", "docx", "pptx", "xlsx"]);
});
