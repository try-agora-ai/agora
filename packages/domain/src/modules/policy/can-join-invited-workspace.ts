export type InvitedJoinRefusal =
  | { code: "already_in_workspace" }
  | { code: "email_unverified" }
  | { code: "workspace_not_found" };

/**
 * #1413 (ADR-0173): whether a person without the invite's link joins a workspace by the invite a member sent to their
 * address. A person belongs to one workspace (#9); an address the provider did not confirm could be someone else's
 * (ADR-0026), and is refused before anything is told of the workspace; without an open invite of that workspace, it
 * answers as one that does not exist.
 */
export function canJoinInvitedWorkspace(input: {
  inWorkspace: boolean;
  emailVerified: boolean;
  inviteOpen: boolean;
}): InvitedJoinRefusal | undefined {
  if (input.inWorkspace) return { code: "already_in_workspace" };
  if (!input.emailVerified) return { code: "email_unverified" };
  if (!input.inviteOpen) return { code: "workspace_not_found" };
  return undefined;
}
