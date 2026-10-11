import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

/** Pasta das migrations deste pacote, quando o código roda a partir do repositório. */
export const defaultMigrationsDir = fileURLToPath(new URL("../../../migrations", import.meta.url));

/** Primeira linha de um arquivo que não pode rodar em transação (`CREATE INDEX CONCURRENTLY`). */
export const NO_TRANSACTION_MARKER = "-- agora:no-transaction";
const STATEMENT_BREAKPOINT = "--> statement-breakpoint";
const CONTROL_TABLE = "agora_migrations";
// Chave fixa do lock consultivo: duas instâncias subindo juntas não aplicam ao mesmo tempo.
const LOCK_KEY = 4_815_162_342;

export type ApplyMigrationsOptions = {
  databaseUrl: string;
  migrationsDir?: string;
};

/**
 * Aplica os arquivos `.sql` pendentes, na ordem do nome, um arquivo por transação.
 * O SQL é gerado pelo Drizzle Kit e revisado; quem vale é o arquivo versionado.
 */
export async function applyMigrations(options: ApplyMigrationsOptions): Promise<{ applied: string[] }> {
  const dir = options.migrationsDir ?? defaultMigrationsDir;
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  const client = new pg.Client({ connectionString: options.databaseUrl });
  await client.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [LOCK_KEY]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS ${CONTROL_TABLE} (
         name text PRIMARY KEY,
         checksum text NOT NULL,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const { rows } = await client.query<{ name: string; checksum: string }>(
      `select name, checksum from ${CONTROL_TABLE}`,
    );
    const known = new Map(rows.map((row) => [row.name, row.checksum]));

    const applied: string[] = [];
    for (const name of files) {
      const content = readFileSync(join(dir, name), "utf8");
      const checksum = createHash("sha256").update(content).digest("hex");
      const previous = known.get(name);
      if (previous !== undefined) {
        if (previous !== checksum) {
          throw new Error(`Migration ${name} was changed after being applied. Add a new file instead.`);
        }
        continue;
      }
      try {
        await applyFile(client, name, content, checksum);
      } catch (error) {
        throw new Error(`Migration ${name} failed: ${error instanceof Error ? error.message : String(error)}`, {
          cause: error,
        });
      }
      applied.push(name);
    }
    return { applied };
  } finally {
    await client.end(); // encerrar a sessão solta o lock consultivo
  }
}

async function applyFile(client: pg.Client, name: string, content: string, checksum: string): Promise<void> {
  const record = `insert into ${CONTROL_TABLE} (name, checksum) values ($1, $2)`;
  const statements = content
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);

  if (content.trimStart().startsWith(NO_TRANSACTION_MARKER)) {
    for (const statement of statements) await client.query(statement);
    await client.query(record, [name, checksum]);
    return;
  }

  await client.query("BEGIN");
  try {
    for (const statement of statements) await client.query(statement);
    await client.query(record, [name, checksum]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/** Cria o banco do endereço, se ainda não existir. Serve para a máquina de desenvolvimento. */
export async function ensureDatabase(databaseUrl: string): Promise<boolean> {
  const target = new URL(databaseUrl);
  const database = decodeURIComponent(target.pathname.slice(1));
  const probe = new pg.Client({ connectionString: databaseUrl });
  try {
    await probe.connect();
    return false;
  } catch (error) {
    if ((error as { code?: string }).code !== "3D000") throw error; // 3D000: banco não existe
  } finally {
    await probe.end().catch(() => undefined);
  }

  const maintenance = new URL(databaseUrl);
  maintenance.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: maintenance.toString() });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(database)}`);
    return true;
  } finally {
    await admin.end();
  }
}
