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

// falha se: as migrations do repositório não rodarem num banco vazio ou não forem registradas
it("as migrations reais criam o banco do zero e registram a inicial na tabela de controle", async () => {
  const databaseUrl = await createScratchDatabase();

  const result = await applyMigrations({ databaseUrl });

  expect(result.applied).toEqual(["0000_init.sql"]);
  expect(await appliedNames(databaseUrl)).toEqual(["0000_init.sql"]);
});

// falha se: a segunda execução reaplicar uma migration já registrada
it("rodar duas vezes não dá erro nem reaplica nada", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({ "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);" });

  const first = await applyMigrations({ databaseUrl, migrationsDir: dir });
  const second = await applyMigrations({ databaseUrl, migrationsDir: dir });

  expect(first.applied).toEqual(["0000_things.sql"]);
  expect(second.applied).toEqual([]);
  expect(await appliedNames(databaseUrl)).toEqual(["0000_things.sql"]);
});

// falha se: os arquivos forem aplicados fora da ordem do nome
it("aplica na ordem do nome e, na execução seguinte, só o arquivo novo", async () => {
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

// falha se: uma migration que quebra no meio deixar metade aplicada ou ficar registrada
it("migration que falha é desfeita por inteiro e não fica registrada", async () => {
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

// falha se: um arquivo já aplicado puder ser editado sem ninguém perceber
it("recusa um arquivo já aplicado cujo conteúdo mudou", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({ "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);" });
  await applyMigrations({ databaseUrl, migrationsDir: dir });
  writeFileSync(join(dir, "0000_things.sql"), "CREATE TABLE things (id bigint PRIMARY KEY);");

  await expect(applyMigrations({ databaseUrl, migrationsDir: dir })).rejects.toThrow(/0000_things\.sql/);
});

// falha se: o arquivo com o marcador rodar dentro de transação (CREATE INDEX CONCURRENTLY recusa)
it("arquivo marcado como sem transação cria índice concorrente válido", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({
    "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY, label text);",
    "0001_label_index.sql":
      "-- agora:no-transaction\nCREATE INDEX CONCURRENTLY things_label_idx ON things (label);",
  });

  await applyMigrations({ databaseUrl, migrationsDir: dir });

  const index = await query<{ indisvalid: boolean }>(
    databaseUrl,
    "select indisvalid from pg_index where indexrelid = 'things_label_idx'::regclass",
  );
  expect(index).toEqual([{ indisvalid: true }]);
});
