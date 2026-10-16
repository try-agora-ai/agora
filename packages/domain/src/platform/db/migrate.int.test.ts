import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { expect, it } from "vitest";
import { createScratchDatabase } from "../../testing/index.ts";
import { applyMigrations } from "./migrate.ts";

function migrationsDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "agora-migrations-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

async function query<T extends pg.QueryResultRow>(databaseUrl: string, text: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return (await client.query<T>(text)).rows;
  } finally {
    await client.end();
  }
}

const appliedNames = async (databaseUrl: string) =>
  (await query<{ name: string }>(databaseUrl, "select name from agora_migrations order by name")).map((r) => r.name);

// fails if: the repository migrations do not run on an empty database or are not recorded
it("the real migrations build the database from scratch and record each one in the control table", async () => {
  const databaseUrl = await createScratchDatabase();

  const result = await applyMigrations({ databaseUrl });

  const all = [
    "0000_init.sql",
    "0001_identity.sql",
    "0002_rooms.sql",
    "0003_room_event.sql",
    "0004_room_member_soft_delete.sql",
    "0005_invites.sql",
    "0006_agent_catalog.sql",
    "0007_default_room.sql",
    "0008_room_renamed.sql",
    "0009_audit_entry.sql",
    "0010_room_agents.sql",
    "0011_run.sql",
  ];
  expect(result.applied).toEqual(all);
  expect(await appliedNames(databaseUrl)).toEqual(all);
});

// fails if: the second run reapplies a migration already recorded
it("running twice neither fails nor reapplies anything", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({ "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);" });

  const first = await applyMigrations({ databaseUrl, migrationsDir: dir });
  const second = await applyMigrations({ databaseUrl, migrationsDir: dir });

  expect(first.applied).toEqual(["0000_things.sql"]);
  expect(second.applied).toEqual([]);
  expect(await appliedNames(databaseUrl)).toEqual(["0000_things.sql"]);
});

// fails if: the files are applied out of name order
it("applies in name order and, on the next run, only the new file", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({
    "0001_add_label.sql": "ALTER TABLE things ADD COLUMN label text;",
    "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);",
  });
  await applyMigrations({ databaseUrl, migrationsDir: dir });
  writeFileSync(join(dir, "0002_add_note.sql"), "ALTER TABLE things ADD COLUMN note text;");

  const result = await applyMigrations({ databaseUrl, migrationsDir: dir });

  expect(result.applied).toEqual(["0002_add_note.sql"]);
  const columns = await query<{ column_name: string }>(
    databaseUrl,
    "select column_name from information_schema.columns where table_name = 'things' order by ordinal_position",
  );
  expect(columns.map((c) => c.column_name)).toEqual(["id", "label", "note"]);
});

// fails if: a migration that breaks midway leaves half applied or gets recorded
it("a failing migration is rolled back entirely and is not recorded", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({
    "0000_broken.sql": "CREATE TABLE half (id integer);\n--> statement-breakpoint\nSELECT * FROM does_not_exist;",
  });

  await expect(applyMigrations({ databaseUrl, migrationsDir: dir })).rejects.toThrow(/0000_broken\.sql/);

  const tables = await query<{ tablename: string }>(
    databaseUrl,
    "select tablename from pg_tables where schemaname = 'public' and tablename = 'half'",
  );
  expect(tables).toEqual([]);
  expect(await appliedNames(databaseUrl)).toEqual([]);
});

// fails if: an already applied file can be edited without anyone noticing
it("rejects an already applied file whose content changed", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({ "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);" });
  await applyMigrations({ databaseUrl, migrationsDir: dir });
  writeFileSync(join(dir, "0000_things.sql"), "CREATE TABLE things (id bigint PRIMARY KEY);");

  await expect(applyMigrations({ databaseUrl, migrationsDir: dir })).rejects.toThrow(/0000_things\.sql/);
});

// fails if: the file with the marker runs inside a transaction (CREATE INDEX CONCURRENTLY refuses)
it("a file marked as no-transaction creates a valid concurrent index", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({
    "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY, label text);",
    "0001_label_index.sql": "-- agora:no-transaction\nCREATE INDEX CONCURRENTLY things_label_idx ON things (label);",
  });

  await applyMigrations({ databaseUrl, migrationsDir: dir });

  const index = await query<{ indisvalid: boolean }>(
    databaseUrl,
    "select indisvalid from pg_index where indexrelid = 'things_label_idx'::regclass",
  );
  expect(index).toEqual([{ indisvalid: true }]);
});
