import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";

/** What the policy needs to know about a person and a Room. `membership` is `null` when they are not in it. */
export type RoomAccessFacts = {
  membership: RoomMembershipFact | null;
};

/**
 * The facts of reading: also the person's role in the workspace as it is now, `null` when they left it or when they
 * are a member of the Room, whose membership decides.
 */
export type RoomReadFacts = RoomAccessFacts & { workspaceRole: WorkspaceRole | null };

/**
 * #304: a `suspended` member lost access to a Collection the Room requires; every policy of a member asks for
 * `active`, and only `canRunAnswerFor` takes a suspended one.
 */
export type RoomMembershipFact = { role: "admin" | "member"; status: "active" | "suspended" };

/**
 * Whether the person reads the Room: an active member does, and so does an Owner of the workspace, without being a
 * member (#21); the caller records each opening by an Owner who is not a member. The role is the one read with the
 * facts, never the session's, so an Owner who loses the role stops reading on their next read.
 */
export function canReadRoom(_actor: AuthContext, facts: RoomReadFacts): boolean {
  return facts.membership?.status === "active" || facts.workspaceRole === "owner";
}
