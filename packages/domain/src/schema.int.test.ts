import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { makeTestDeps } from "./testing/deps.ts";
import { databaseTables, tableConventionProblems } from "./testing/schema-conventions.ts";

// fails if: the reviewed SQL of the migrations builds a table that breaks a database convention of ADR-0015, even
// when the Drizzle schema follows them (#42)
it("every table the migrations build follows the database conventions", async () => {
  const deps = makeTestDeps();

  const tables = await databaseTables(deps.db);

  expect(tables.map((table) => table.name)).toContain("room_event");
  expect(tableConventionProblems(tables)).toEqual([]);
});

// fails if: the reading of the database misses the key, the type or the nullability of a column
it("reads the primary key, the type and NOT NULL of each column from the database", async () => {
  const deps = makeTestDeps();
  let problems: string[] = [];

  // Rolled back, so the probe table never reaches the tests that follow.
  await expect(
    deps.db.transaction(async (tx) => {
      await tx.execute(sql`CREATE TABLE convention_probe (id uuid, workspace_id uuid, created_at text NOT NULL)`);
      const tables = await databaseTables(tx);
      problems = tableConventionProblems(tables.filter((table) => table.name === "convention_probe"));
      tx.rollback();
    }),
  ).rejects.toThrow("Rollback");

  expect(problems).toEqual([
    'Column "convention_probe.id": not the primary key. Declare it with .primaryKey().',
    'Column "convention_probe.created_at": type is "text". It is a timestamptz: use timestamp("created_at", { withTimezone: true }).',
    'Column "convention_probe.workspace_id": accepts NULL, so a row could belong to no workspace. Declare it with .notNull().',
  ]);
});

// fails if: the reading of the database takes a created_at that accepts NULL for NOT NULL (review of #209)
it("reports a created_at the database accepts NULL in", async () => {
  const deps = makeTestDeps();
  let problems: string[] = [];

  // Rolled back, so the probe table never reaches the tests that follow.
  await expect(
    deps.db.transaction(async (tx) => {
      await tx.execute(
        sql`CREATE TABLE convention_probe (id uuid PRIMARY KEY, workspace_id uuid NOT NULL, created_at timestamptz)`,
      );
      const tables = await databaseTables(tx);
      problems = tableConventionProblems(tables.filter((table) => table.name === "convention_probe"));
      tx.rollback();
    }),
  ).rejects.toThrow("Rollback");

  expect(problems).toEqual([
    'Column "convention_probe.created_at": accepts NULL. Declare it with .notNull().defaultNow().',
  ]);
});
