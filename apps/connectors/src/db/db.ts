import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.ts";

export type Db = NodePgDatabase<typeof schema> & { $client: pg.Pool };

/** A transaction on the Connectors' database: what a write that must go with another receives. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The pool of the Connectors' own database (ADR-0004). */
export function createDb(options: { url: string; max?: number; onPoolError?: (error: Error) => void }): Db {
  const pool = new pg.Pool({ connectionString: options.url, max: options.max ?? 10, connectionTimeoutMillis: 5_000 });
  // Without a listener, an error on an idle connection crashes the process.
  pool.on("error", (error) => options.onPoolError?.(error));
  return drizzle({ client: pool, schema });
}

export async function closeDb(db: Db): Promise<void> {
  await db.$client.end();
}
