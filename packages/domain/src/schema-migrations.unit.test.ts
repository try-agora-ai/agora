import { readdirSync, readFileSync } from "node:fs";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { expect, it } from "vitest";
import * as schema from "./schema.ts";

// fails if: a table, column, default or check of the Drizzle schema differs from what the migrations build, which the
// next `db:generate` would turn into a migration nobody asked for
it("the schema described in Drizzle is the one the migrations build", async () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const built = JSON.parse(readFileSync(new URL(last, meta), "utf8"));

  const described = generateDrizzleJson(schema, built.id);

  expect(await generateMigration(built, described)).toEqual([]);
});

// fails if: a migration is added without the snapshot `db:generate` writes beside it, so the test above compares the
// schema with the migrations before it
it("the last snapshot is the one of the last migration", () => {
  const folder = new URL("../migrations/", import.meta.url);
  const numberOf = (file: string) => file.slice(0, 4);
  const lastMigration = readdirSync(folder)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .at(-1);
  const lastSnapshot = readdirSync(new URL("meta/", folder))
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);

  expect(lastSnapshot && numberOf(lastSnapshot)).toBe(lastMigration && numberOf(lastMigration));
});

// fails if: a rule of the personal conversation (ADR-0086) leaves the database: it would be one, kept only by the code
it("the database keeps the rules of a personal conversation", () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const { tables } = JSON.parse(readFileSync(new URL(last, meta), "utf8"));

  expect(Object.keys(tables["public.room"].checkConstraints).sort()).toEqual(
    expect.arrayContaining([
      "room_deleted_personal_check",
      "room_kind_check",
      "room_personal_not_archived_check",
      "room_personal_not_default_check",
    ]),
  );
});
