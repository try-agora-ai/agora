import { is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import type { Db } from "../platform/db/create-db.ts";
import type { Tx } from "../platform/db/tx.ts";

// Database naming rules of ADR-0015, checked against the Drizzle schema by `schema.unit.test.ts` and against the
// database the migrations build by `schema.int.test.ts`. Not covered: the type of `id` and of `workspace_id`, the
// foreign keys, and any column other than the three required ones beyond its name and the timestamptz rule.

/** Tables that are not scoped to a workspace by design. Adding one here needs an ADR that says why. */
const GLOBAL_TABLES: ReadonlySet<string> = new Set([
  // ADR-0020: the login tables of Better Auth. A person and their sessions exist before any workspace.
  "user",
  "session",
  "account",
  "verification",
  // ADR-0127: the operator's sign-up invites and the waitlist exist before the workspace they would create.
  "signup_invite",
  "waitlist_entry",
  // ADR-0173: one Trial per address, kept past the workspace and the person that took it.
  "trial_claim",
  // ADR-0137: the copy of a person's provider photo, one per person as `user`, whatever the workspace.
  "user_photo",
]);

/** The table whose `id` is the workspace: every other table points to it through `workspace_id`. */
const WORKSPACE_TABLE = "workspace";

/** Singular words that end in "s" and would otherwise look like a plural. */
const SINGULAR_ENDING_IN_S: ReadonlySet<string> = new Set(["alias", "canvas", "news"]);

const SNAKE_CASE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const REQUIRED_COLUMNS = ["id", "created_at"];
// With or without a precision: "timestamp with time zone", "timestamp (3) with time zone".
const isTimestamptz = (type: string) => type.startsWith("timestamp") && type.includes("with time zone");

/** A table as both the Drizzle schema and `information_schema` can describe it. */
type TableShape = {
  name: string;
  columns: Array<{ name: string; type: string; notNull: boolean; primaryKey: boolean }>;
};

function looksPlural(tableName: string): boolean {
  const lastWord = tableName.split("_").at(-1) ?? "";
  if (SINGULAR_ENDING_IN_S.has(lastWord)) return false;
  return /s$/.test(lastWord) && !/(ss|us|is)$/.test(lastWord);
}

/** Returns one message per broken rule; an empty list means the tables follow the conventions. */
export function tableConventionProblems(tables: TableShape[]): string[] {
  const problems: string[] = [];
  for (const { name: table, columns } of tables) {
    const column = (name: string) => columns.find((candidate) => candidate.name === name);

    if (!SNAKE_CASE.test(table)) {
      problems.push(`Table "${table}": name is not snake_case. Rename it using lowercase words joined by "_".`);
    }
    if (looksPlural(table)) {
      problems.push(
        `Table "${table}": name looks plural. Table names are singular ("room", not "rooms"); if the word is ` +
          "singular, add it to SINGULAR_ENDING_IN_S in schema-conventions.ts.",
      );
    }
    for (const required of REQUIRED_COLUMNS) {
      if (!column(required)) problems.push(`Table "${table}": missing column "${required}". Add it.`);
    }
    const id = column("id");
    if (id && !id.primaryKey) {
      problems.push(`Column "${table}.id": not the primary key. Declare it with .primaryKey().`);
    }
    const createdAt = column("created_at");
    if (createdAt && !isTimestamptz(createdAt.type)) {
      problems.push(
        `Column "${table}.created_at": type is "${createdAt.type}". It is a timestamptz: use ` +
          'timestamp("created_at", { withTimezone: true }).',
      );
    }
    if (createdAt && !createdAt.notNull) {
      problems.push(`Column "${table}.created_at": accepts NULL. Declare it with .notNull().defaultNow().`);
    }
    const workspaceId = column("workspace_id");
    if (!GLOBAL_TABLES.has(table) && table !== WORKSPACE_TABLE) {
      if (!workspaceId) {
        problems.push(
          `Table "${table}": missing column "workspace_id". Every domain table is scoped to a workspace; if this ` +
            "table is global by design, add it to GLOBAL_TABLES in schema-conventions.ts and cite the ADR.",
        );
      } else if (!workspaceId.notNull) {
        problems.push(
          `Column "${table}.workspace_id": accepts NULL, so a row could belong to no workspace. Declare it with ` +
            ".notNull().",
        );
      }
    }
    for (const { name, type } of columns) {
      if (!SNAKE_CASE.test(name)) {
        problems.push(
          `Column "${table}.${name}": name is not snake_case. Pass the database name explicitly, as in ` +
            'timestamp("created_at", ...).',
        );
      }
      if (name !== "created_at" && type.startsWith("timestamp") && !isTimestamptz(type)) {
        problems.push(
          `Column "${table}.${name}": type is "${type}". Dates are always timestamptz: use ` +
            "timestamp(..., { withTimezone: true }).",
        );
      }
    }
  }
  return problems;
}

type ColumnRow = {
  table_name: string;
  column_name: string;
  data_type: string;
  not_null: boolean;
  primary_key: boolean;
};

/**
 * The tables of the `public` schema as the database has them, without the control table of the migration applier
 * (ADR-0003), which is not a table of the product.
 */
export async function databaseTables(db: Db | Tx): Promise<TableShape[]> {
  const { rows } = await db.execute<ColumnRow>(sql`
    SELECT c.table_name, c.column_name, c.data_type, c.is_nullable = 'NO' AS not_null,
      EXISTS (
        SELECT 1
        FROM information_schema.table_constraints k
        JOIN information_schema.key_column_usage u
          ON u.constraint_schema = k.constraint_schema AND u.constraint_name = k.constraint_name
        WHERE k.constraint_type = 'PRIMARY KEY' AND k.table_schema = c.table_schema
          AND k.table_name = c.table_name AND u.column_name = c.column_name
      ) AS primary_key
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.table_name <> 'agora_migrations'
    ORDER BY c.table_name, c.ordinal_position
  `);
  const tables = new Map<string, TableShape>();
  for (const row of rows) {
    const table = tables.get(row.table_name) ?? { name: row.table_name, columns: [] };
    table.columns.push({
      name: row.column_name,
      type: row.data_type,
      notNull: row.not_null,
      primaryKey: row.primary_key,
    });
    tables.set(row.table_name, table);
  }
  return [...tables.values()];
}

/** The rules above, for the tables found among `schemaExports` (the module object of `schema.ts`). */
export function schemaConventionProblems(schemaExports: Record<string, unknown>): string[] {
  const tables: TableShape[] = [];
  for (const exported of Object.values(schemaExports)) {
    if (!is(exported, PgTable)) continue;
    const { name, columns, primaryKeys } = getTableConfig(exported);
    const keyed = new Set(primaryKeys.flatMap((key) => key.columns.map((column) => column.name)));
    tables.push({
      name,
      columns: columns.map((column) => ({
        name: column.name,
        type: column.getSQLType(),
        notNull: column.notNull,
        primaryKey: column.primary || keyed.has(column.name),
      })),
    });
  }
  return tableConventionProblems(tables);
}
