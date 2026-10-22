import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { confirmFullLoad } from "./connections.repo.ts";

/**
 * ADR-0051: the full load a reconnection with another account left pending, asked of the Connectors; the mark leaves
 * the row only once they took it for authorization `grant`. False when they could not be asked: it stays pending, and
 * the next reconnection or read of the Connection asks again.
 */
export async function askFullLoad(
  deps: Pick<Deps, "db" | "librarySources">,
  auth: AuthContext,
  connection: { id: string; grant: number },
): Promise<boolean> {
  const taken = await deps.librarySources.reconnected(auth.workspaceId, connection.id, true);
  if (!taken.ok) return false;
  await confirmFullLoad(deps.db, auth, connection);
  return true;
}
