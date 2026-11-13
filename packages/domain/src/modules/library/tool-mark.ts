import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { catalogIdOf } from "./tool-catalog.ts";
import { findToolRecord } from "./tools.repo.ts";

/** Launch pack: the catalog's id of an active Tool's server, for the mark of its requests; `null` when it is another. */
export async function findToolCatalogId(db: Db | Tx, auth: AuthContext, toolId: string): Promise<string | null> {
  const record = await findToolRecord(db, auth, toolId);
  return record ? catalogIdOf(record.serverUrl) : null;
}
