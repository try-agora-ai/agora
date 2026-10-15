import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

// Database naming rules of ADR-0015, checked against the Drizzle schema by `schema.unit.test.ts`.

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

function looksPlural(tableName: string): boolean {
  const lastWord = tableName.split("_").at(-1) ?? "";
  if (SINGULAR_ENDING_IN_S.has(lastWord)) return false;
  return /s$/.test(lastWord) && !/(ss|us|is)$/.test(lastWord);
}

/**
 * Returns one message per broken rule in the tables found among `schemaExports`
 * (the module object of `schema.ts`); an empty list means the schema follows the conventions.
 */
export function schemaConventionProblems(schemaExports: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const exported of Object.values(schemaExports)) {
    if (!is(exported, PgTable)) continue;
    const { name: table, columns } = getTableConfig(exported);
    const columnNames = new Set(columns.map((column) => column.name));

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
      if (!columnNames.has(required)) problems.push(`Table "${table}": missing column "${required}". Add it.`);
    }
    if (!columnNames.has("workspace_id") && !GLOBAL_TABLES.has(table) && table !== WORKSPACE_TABLE) {
      problems.push(
        `Table "${table}": missing column "workspace_id". Every domain table is scoped to a workspace; if this ` +
          "table is global by design, add it to GLOBAL_TABLES in schema-conventions.ts and cite the ADR.",
      );
    }
    for (const column of columns) {
      if (!SNAKE_CASE.test(column.name)) {
        problems.push(
          `Column "${table}.${column.name}": name is not snake_case. Pass the database name explicitly, as in ` +
            'timestamp("created_at", ...).',
        );
      }
      const sqlType = column.getSQLType();
      if (sqlType.startsWith("timestamp") && !sqlType.includes("with time zone")) {
        problems.push(
          `Column "${table}.${column.name}": type is "${sqlType}". Dates are always timestamptz: use ` +
            "timestamp(..., { withTimezone: true }).",
        );
      }
    }
  }
  return problems;
}
