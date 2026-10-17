import { integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { expect, it } from "vitest";
import * as schema from "./schema.ts";
import { schemaConventionProblems } from "./testing/schema-conventions.ts";

const id = () => uuid("id").primaryKey();
const workspaceId = () => uuid("workspace_id").notNull();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

// fails if: a table of the real schema breaks a database convention of ADR-0015
it("every table of the schema follows the database conventions", () => {
  expect(schemaConventionProblems(schema)).toEqual([]);
});

it("a table inside the conventions has no problem, and exports that are not tables are skipped", () => {
  const invite = pgTable("workspace_invite", {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    status: text("status").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: createdAt(),
  });

  expect(schemaConventionProblems({ invite, notATable: { name: "Rooms" }, helper: () => invite })).toEqual([]);
});

// fails if: the first table with a plural or non-snake_case name passes
it("reports a plural table name and a name that is not snake_case", () => {
  const rooms = pgTable("rooms", { id: id(), workspaceId: workspaceId(), createdAt: createdAt() });
  const camel = pgTable("roomMember", { id: id(), workspaceId: workspaceId(), createdAt: createdAt() });
  const status = pgTable("run_status", { id: id(), workspaceId: workspaceId(), createdAt: createdAt() });

  expect(schemaConventionProblems({ rooms })).toEqual([expect.stringContaining('Table "rooms": name looks plural')]);
  expect(schemaConventionProblems({ camel })).toEqual([
    expect.stringContaining('Table "roomMember": name is not snake_case'),
  ]);
  expect(schemaConventionProblems({ status })).toEqual([]);
});

// fails if: a table without id, created_at or workspace_id passes
it("reports each required column that is missing", () => {
  const room = pgTable("room", { name: text("name") });

  expect(schemaConventionProblems({ room })).toEqual([
    'Table "room": missing column "id". Add it.',
    'Table "room": missing column "created_at". Add it.',
    expect.stringContaining('Table "room": missing column "workspace_id". Every domain table is scoped to a workspace'),
  ]);
});

// fails if: a required column passes on its name alone, whatever its type, key or nullability (#42)
it("reports an id that is not the primary key, a created_at that is not a NOT NULL timestamptz, and a nullable workspace_id", () => {
  const noKey = pgTable("room", { id: uuid("id"), workspaceId: workspaceId(), createdAt: createdAt() });
  const textDate = pgTable("room", { id: id(), workspaceId: workspaceId(), createdAt: text("created_at").notNull() });
  const nullableDate = pgTable("room", {
    id: id(),
    workspaceId: workspaceId(),
    createdAt: timestamp("created_at", { withTimezone: true }),
  });
  const nullableWorkspace = pgTable("room", { id: id(), workspaceId: uuid("workspace_id"), createdAt: createdAt() });

  expect(schemaConventionProblems({ noKey })).toEqual([
    'Column "room.id": not the primary key. Declare it with .primaryKey().',
  ]);
  expect(schemaConventionProblems({ textDate })).toEqual([
    'Column "room.created_at": type is "text". It is a timestamptz: use timestamp("created_at", { withTimezone: true }).',
  ]);
  expect(schemaConventionProblems({ nullableDate })).toEqual([
    'Column "room.created_at": accepts NULL. Declare it with .notNull().defaultNow().',
  ]);
  expect(schemaConventionProblems({ nullableWorkspace })).toEqual([
    'Column "room.workspace_id": accepts NULL, so a row could belong to no workspace. Declare it with .notNull().',
  ]);
});

// fails if: the workspace table itself, or a login table that ADR-0020 makes global, is asked for workspace_id
it("the workspace table and the global login tables need no workspace_id", () => {
  const tables = Object.fromEntries(
    ["workspace", "user", "session", "account", "verification"].map((name) => [
      name,
      pgTable(name, { id: id(), createdAt: createdAt() }),
    ]),
  );

  expect(schemaConventionProblems(tables)).toEqual([]);
});

// fails if: a camelCase column or a timestamp without time zone passes
it("reports a column that is not snake_case and a timestamp without time zone", () => {
  const room = pgTable("room", {
    id: id(),
    workspaceId: workspaceId(),
    createdAt: createdAt(),
    lastSeq: integer(),
    archivedAt: timestamp("archived_at"),
    closedAt: timestamp("closed_at", { precision: 3 }),
  });

  expect(schemaConventionProblems({ room })).toEqual([
    expect.stringContaining('Column "room.lastSeq": name is not snake_case'),
    expect.stringContaining('Column "room.archived_at": type is "timestamp". Dates are always timestamptz'),
    expect.stringContaining('Column "room.closed_at": type is "timestamp (3)". Dates are always timestamptz'),
  ]);
});
