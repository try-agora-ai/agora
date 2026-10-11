import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "../../schema.ts";

export type Db = NodePgDatabase<typeof schema> & { $client: pg.Pool };

export type CreateDbOptions = {
  /** URL of this service's database. Each service gets its own. */
  url: string;
  max?: number;
  connectionTimeoutMs?: number;
  onPoolError?: (error: Error) => void;
};

export function createDb(options: CreateDbOptions): Db {
  const pool = new pg.Pool({
    connectionString: options.url,
    max: options.max ?? 10,
    connectionTimeoutMillis: options.connectionTimeoutMs ?? 5_000,
  });
  // Without a listener, an error on an idle connection crashes the process.
  pool.on("error", (error) => options.onPoolError?.(error));
  return drizzle({ client: pool, schema });
}

export async function closeDb(db: Db): Promise<void> {
  await db.$client.end();
}
