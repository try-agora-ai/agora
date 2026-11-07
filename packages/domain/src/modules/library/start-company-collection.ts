import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { insertCollection } from "./library.repo.ts";

/** #909: the workspace's first Collection commits with its Owner and default Room. */
export async function startCompanyCollection(tx: Tx, auth: AuthContext, now: Date): Promise<void> {
  await insertCollection(tx, auth, {
    id: uuidv7(now),
    name: "Company",
    description: "",
    audience: "open",
    now,
    isCompany: true,
  });
}
