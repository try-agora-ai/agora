import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";

/**
 * One line per grant or revocation (#245): the Collection, the person, who did it and how many grants of the
 * workspace are active after it, the source of that metric (without the workspace as a label, ADR-0014). Ids only:
 * no names of people.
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
