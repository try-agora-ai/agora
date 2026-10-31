import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageTools } from "../policy/index.ts";
import { catalogClientFor, serverKey, TOOL_CATALOG, type ToolCatalogEntry } from "./tool-catalog.ts";
import { listToolRecords, type ToolAuthMethod } from "./tools.repo.ts";

/**
 * An entry of the catalog as "Add tool" shows it (#623): whether it can be connected here, which needs a client the
 * operator registered when the server registers none, and the active Tool already bound to its server, if any.
 */
export type ToolCatalogItem = Omit<ToolCatalogEntry, "registration"> & {
  available: boolean;
  /** How it was connected says how it is reconnected: signing in again, or a new token on its page. */
  tool: { id: string; needsReconnecting: boolean; authMethod: ToolAuthMethod } | null;
};

/** #623: the catalog of remote MCP servers, in its order, for whoever manages the Tools. */
export async function listToolCatalog(
  deps: Pick<Deps, "db" | "toolCatalogClients">,
  auth: AuthContext,
): Promise<Result<ToolCatalogItem[], { code: "forbidden" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageTools({ role })) return err({ code: "forbidden" });
  const tools = await listToolRecords(deps.db, auth);
  return ok(
    TOOL_CATALOG.map(({ registration, ...entry }) => {
      // The oldest Tool on the server stands for it, as the list shows the oldest first.
      const tool = tools.find((each) => serverKey(each.serverUrl) === serverKey(entry.serverUrl));
      return {
        ...entry,
        available: registration === "dynamic" || catalogClientFor(deps.toolCatalogClients, entry.serverUrl) !== null,
        tool:
          tool === undefined
            ? null
            : {
                id: tool.id,
                needsReconnecting: tool.needsReconnectingGrant === tool.credentialGrant,
                authMethod: tool.authMethod,
              },
      };
    }),
  );
}
