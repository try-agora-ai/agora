import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomKind } from "./can-read-conversation.ts";
import type { RoomReadFacts } from "./can-read-room.ts";

/** #439: the facts of archiving and restoring: the reading ones, with the role always read, and the default Room. */
export type RoomArchiveFacts = RoomReadFacts & { isDefault: boolean; kind: RoomKind };

const activeAdmin = (facts: RoomArchiveFacts) =>
  facts.membership?.status === "active" && facts.membership.role === "admin";

/**
 * Whether the person archives the Room (decision 4 of epic #437): an active admin of it, or an Owner of the workspace,
 * a member of it or not (from All rooms). The default Room never. The role is the one read with the facts, never the
 * session's.
 */
export function canArchiveRoom(_actor: AuthContext, facts: RoomArchiveFacts): boolean {
  // ADR-0086: a personal conversation is deleted by its owner, never archived. ADR-0135: a direct message neither.
  if (facts.isDefault || facts.kind !== "room") return false;
  return activeAdmin(facts) || facts.workspaceRole === "owner";
}

/** Whether the person restores the archived Room: only an active admin of it; being Owner does not count (#437). */
export function canRestoreRoom(_actor: AuthContext, facts: RoomArchiveFacts): boolean {
  return activeAdmin(facts);
}
