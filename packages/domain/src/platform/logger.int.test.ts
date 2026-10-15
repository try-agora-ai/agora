import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { makeTestDeps } from "../testing/deps.ts";
import { errorFields, type LogFields } from "./logger.ts";

const canary = "ZZCANARY-PRIVATE-CONTENT";

// fails if: the Drizzle wrapper hides SQLSTATE or exposes query parameters and Postgres details
it.each([
  { code: "23505", query: sql`INSERT INTO log_redaction_probe (value) VALUES (${canary}), (${canary})` },
  { code: "22P02", query: sql`SELECT ${canary}::integer` },
])("a Drizzle error preserves SQLSTATE $code without private content", async ({ code, query }) => {
  const deps = makeTestDeps();
  let fields: LogFields | undefined;

  try {
    await deps.db.transaction(async (tx) => {
      await tx.execute(sql`CREATE TEMP TABLE log_redaction_probe (value text UNIQUE) ON COMMIT DROP`);
      await tx.execute(query);
    });
  } catch (error) {
    fields = errorFields(error);
  }

  expect(fields).toMatchObject({ errorName: "DrizzleQueryError", errorCode: code });
  expect(fields?.stack).toMatch(/^\s*at /);
  expect(Object.keys(fields ?? {}).sort()).toEqual(["errorCode", "errorName", "stack"]);
  expect(JSON.stringify(fields).toLowerCase()).not.toContain("zzcanary-private-content");
});
