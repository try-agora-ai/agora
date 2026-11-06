import { getTableName } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { messageReaction } from "./rooms.schema.ts";

const ordered = <T extends { name: string }>(items: T[]) => items.sort((a, b) => a.name.localeCompare(b.name));
const expression = (sql: string) =>
  sql
    .replaceAll('"', "")
    .replaceAll("message_reaction.", "")
    .replace(/[()\s]/g, "");

// fails if: the model used for future migrations drifts from the reviewed, applied reaction columns
it("the reaction model and the applied migration agree on columns and storage types", async () => {
  const deps = makeTestDeps();
  const model = getTableConfig(messageReaction);
  const stored = await deps.db.$client.query<{ name: string; type: string; required: boolean; primary: boolean }>(
    `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as required,
      exists(select 1 from pg_index i where i.indrelid = a.attrelid and i.indisprimary and a.attnum = any(i.indkey)) as primary
     from pg_attribute a where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped`,
    [model.name],
  );
  expect(stored.rows).toHaveLength(7);
  expect(
    ordered(
      model.columns.map((column) => ({
        name: column.name,
        type: column.getSQLType(),
        required: column.notNull,
        primary: column.primary,
      })),
    ),
  ).toEqual(ordered(stored.rows));
});

// fails if: the next migration loses reaction ownership, purge cascades, uniqueness, or positive targets
it("the reaction model preserves the ownership, uniqueness and purge constraints of its migration", async () => {
  const deps = makeTestDeps();
  const model = getTableConfig(messageReaction);
  const foreignKeys = await deps.db.$client.query<{
    name: string;
    columns: string[];
    target: string;
    targetColumns: string[];
    onDelete: string;
  }>(
    `select c.conname as name,
      array(select a.attname::text from unnest(c.conkey) with ordinality k(num, position)
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.num order by k.position) as columns,
      c.confrelid::regclass::text as target,
      array(select a.attname::text from unnest(c.confkey) with ordinality k(num, position)
        join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.num order by k.position) as "targetColumns",
      case c.confdeltype when 'c' then 'cascade' when 'a' then 'no action' else c.confdeltype::text end as "onDelete"
     from pg_constraint c where c.conrelid = $1::regclass and c.contype = 'f'`,
    [model.name],
  );
  expect(foreignKeys.rows).toHaveLength(3);
  expect(
    ordered(
      model.foreignKeys.map((key) => {
        const reference = key.reference();
        return {
          name: key.getName(),
          columns: reference.columns.map((column) => column.name),
          target: getTableName(reference.foreignTable),
          targetColumns: reference.foreignColumns.map((column) => column.name),
          onDelete: key.onDelete,
        };
      }),
    ),
  ).toEqual(ordered(foreignKeys.rows));
  const indexes = await deps.db.$client.query<{ name: string; unique: boolean; columns: string[] }>(
    `select ci.relname as name, i.indisunique as unique,
      array(select a.attname::text from unnest(i.indkey) with ordinality k(num, position)
        join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.num order by k.position) as columns
     from pg_index i join pg_class ci on ci.oid = i.indexrelid where i.indrelid = $1::regclass and not i.indisprimary`,
    [model.name],
  );
  expect(indexes.rows).toHaveLength(1);
  expect(
    ordered(
      model.indexes.map((index) => {
        const name = index.config.name;
        if (!name) throw new Error("A reaction key must have a stable migration name");
        return {
          name,
          unique: index.config.unique,
          columns: index.config.columns.map((column) => {
            if (!("name" in column)) throw new Error("A reaction key must name its columns");
            return column.name;
          }),
        };
      }),
    ),
  ).toEqual(ordered(indexes.rows));
  const checks = await deps.db.$client.query<{ name: string; expression: string }>(
    "select conname as name, pg_get_expr(conbin, conrelid) as expression from pg_constraint where conrelid = $1::regclass and contype = 'c'",
    [model.name],
  );
  expect(checks.rows).toHaveLength(1);
  expect(
    ordered(
      model.checks.map((check) => ({
        name: check.name,
        expression: expression(new PgDialect().sqlToQuery(check.value).sql),
      })),
    ),
  ).toEqual(ordered(checks.rows.map((check) => ({ ...check, expression: expression(check.expression) }))));
});
