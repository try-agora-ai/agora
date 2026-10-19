import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { ConnectedAccount, OAuthProvider } from "../../ports/connection-credentials.ts";
import { findActiveRole, findPeopleNames } from "../identity/index.ts";
import { canManageLibrary } from "../policy/index.ts";
import { listSourceConnections } from "./connections.repo.ts";

/** A source connected by an Owner: "Connected by <person> on <date>", and the account that authorized. */
export type SourceConnectionView = {
  id: string;
  kind: OAuthProvider;
  name: string;
  connectedBy: { id: string; name: string | null };
  connectedAt: Date;
  account: ConnectedAccount;
};

/** The Connections to Notion and Google Drive of the workspace, the oldest first: for whoever manages the Library. */
export async function listConnections(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<SourceConnectionView[], { code: "forbidden" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageLibrary({ role })) return err({ code: "forbidden" });
  const connections = await listSourceConnections(deps.db, auth);
  const names = await findPeopleNames(deps.db, auth, [...new Set(connections.map((each) => each.connectedBy))]);
  return ok(
    connections.map((each) => ({
      ...each,
      connectedBy: { id: each.connectedBy, name: names.get(each.connectedBy) ?? null },
    })),
  );
}
