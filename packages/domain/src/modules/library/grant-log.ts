import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";

/**
 * One line per grant or revocation (#245): the Collection, the person, who did it and how many grants of the
 * workspace are active after it. The metric of active grants is the API's, without the workspace (ADR-0014); this line
 * is where a workspace's own count is. Ids only: no names of people.
 */
export function logGrantChange(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  action: "grant" | "revoke",
  change: { collectionId: string; userId: string; activeGrants: number },
): void {
  deps.logger.info(action === "grant" ? "access granted" : "access revoked", {
    collectionId: toPublicId("collection", change.collectionId),
    subjectId: toPublicId("user", change.userId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    activeGrants: change.activeGrants,
  });
}
