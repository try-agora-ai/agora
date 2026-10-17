import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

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
export type TableShape = {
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
