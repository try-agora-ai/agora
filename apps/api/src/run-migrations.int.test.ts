import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, createDb } from "@agora/domain";
import { createScratchDatabase, makeTestDeps, missingDatabase } from "@agora/domain/testing";
import { expect, it, onTestFinished } from "vitest";
import { runMigrations } from "./run-migrations.ts";

/** A database of this worker that does not exist yet, and a way to see whether it was created. */
async function withMissingDatabase(
  test: (url: string, name: string, databases: () => Promise<string[]>) => Promise<void>,
) {
  const { url, name } = missingDatabase();
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const adminDb = createDb({ url: admin.toString(), max: 1 });
  const databases = async () =>
    (
      await adminDb.$client.query<{ datname: string }>("select datname from pg_database where datname = $1", [name])
    ).rows.map((row) => row.datname);
  try {
    await test(url, name, databases);
  } finally {
    await closeDb(adminDb);
  }
}

// fails if: the command creates a missing database without being asked, exits 0, or logs the URL with its password
it("without --create-database a missing database exits 1, names the database and creates nothing", async () => {
  await withMissingDatabase(async (url, name, databases) => {
    const { logger } = makeTestDeps();

    const code = await runMigrations(logger, { API_DATABASE_URL: url }, []);

    expect(code).toBe(1);
    expect(logger.lines).toMatchObject([
      {
        level: "error",
        msg: "migrations refused to run",
        reason: `Database "${name}" does not exist. Create it with CREATE DATABASE "${name}", or, on the development machine, run the migrations with --create-database.`,
      },
    ]);
    expect(JSON.stringify(logger.lines)).not.toContain("://");
    expect(await databases()).toEqual([]);
  });
});

// fails if: --create-database does not create the database, or simultaneous runs fail or apply twice
it("five simultaneous runs with --create-database create the database once and migrate it once", async () => {
  await withMissingDatabase(async (url, name, databases) => {
    const { logger } = makeTestDeps();

    const codes = await Promise.all(
      Array.from({ length: 5 }, () => runMigrations(logger, { API_DATABASE_URL: url }, ["--create-database"])),
    );

    expect(codes).toEqual([0, 0, 0, 0, 0]);
    expect(logger.lines).toHaveLength(5);
    expect(logger.lines.filter((line) => line.databaseCreated === true)).toHaveLength(1);
    expect(logger.lines.flatMap((line) => line.applied)).toContain("0000_init.sql");
    expect(logger.lines.filter((line) => Array.isArray(line.applied) && line.applied.length > 0)).toHaveLength(1);
    expect(await databases()).toEqual([name]);
  });
});

// fails if: a MIGRATIONS_DIR without migrations exits 0, or the log does not say which folder was searched
it("a MIGRATIONS_DIR without .sql files exits 1 and names the folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agora-migrations-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const { logger } = makeTestDeps();

  const code = await runMigrations(
    logger,
    { API_DATABASE_URL: await createScratchDatabase(), MIGRATIONS_DIR: dir },
    [],
  );

  expect(code).toBe(1);
  expect(logger.lines).toMatchObject([
    {
      level: "error",
      msg: "migrations refused to run",
      reason: `No .sql migration files in ${dir}. Point MIGRATIONS_DIR at the folder with the migrations.`,
    },
  ]);
});

// fails if: a checksum refusal reaches the command as a plain Error, which throws instead of logging and exiting 1
it("a migration changed after being applied exits 1 and names the file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agora-migrations-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const env = { API_DATABASE_URL: await createScratchDatabase(), MIGRATIONS_DIR: dir };
  const { logger } = makeTestDeps();
  writeFileSync(join(dir, "0000_things.sql"), "CREATE TABLE things (id integer PRIMARY KEY);");
  expect(await runMigrations(logger, env, [])).toBe(0);
  writeFileSync(join(dir, "0000_things.sql"), "CREATE TABLE things (id bigint PRIMARY KEY);");

  const code = await runMigrations(logger, env, []);

  expect(code).toBe(1);
  expect(logger.lines.at(-1)).toMatchObject({
    level: "error",
    msg: "migrations refused to run",
    reason: "Migration 0000_things.sql was changed after being applied. Add a new file instead.",
  });
});

// fails if: the counts a data migration tells (#1309: the agents moved per workspace) stay out of the command's log
it("the log of the applied migrations carries what each one told with RAISE NOTICE", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agora-migrations-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "0000_tells.sql"),
    "DO $$ BEGIN RAISE NOTICE 'moved: workspace=workspace_1 agents=2'; END $$;",
  );
  const { logger } = makeTestDeps();

  const code = await runMigrations(
    logger,
    { API_DATABASE_URL: await createScratchDatabase(), MIGRATIONS_DIR: dir },
    [],
  );

  expect(code).toBe(0);
  expect(logger.lines).toEqual([
    expect.objectContaining({
      msg: "migrations applied",
      applied: ["0000_tells.sql"],
      notices: [{ migration: "0000_tells.sql", message: "moved: workspace=workspace_1 agents=2" }],
    }),
  ]);
});
