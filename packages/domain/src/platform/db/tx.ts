import type { Db } from "./create-db.ts";

/** The handle inside `db.transaction(...)`. A function that must run in the caller's transaction takes it. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
