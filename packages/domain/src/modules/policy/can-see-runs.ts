import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomKind } from "./can-read-conversation.ts";

/**
 * Whether the person sees Runs, in Manage (#22): every run of the workspace, who asked for it and what it cost. Only an
 * Owner does, the role with access to all of the workspace's content. ADR-0086, ADR-0135: never the runs of a personal
 * conversation or of a direct message, which are not the workspace's to read.
 */
export function canSeeRuns(actor: AuthContext, facts?: { kind: RoomKind }): boolean {
  return actor.role === "owner" && (facts === undefined || facts.kind === "room");
}
