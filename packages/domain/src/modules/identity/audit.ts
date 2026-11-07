import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";

type AuditAction =
  | "invite.created"
  | "invite.accepted"
  | "invite.revoked"
  | "member.role_changed"
  | "member.agents_allowed"
  | "member.agents_disallowed"
  | "member.removed"
  | "workspace.agent_creation_changed"
  | "workspace.skill_creation_changed";

/** The person, invite or workspace an action was about. */
type AuditSubject = { userId: string } | { inviteId: string } | { workspaceId: string };

const subjectIdOf = (subject: AuditSubject): string => {
  if ("userId" in subject) return toPublicId("user", subject.userId);
  if ("inviteId" in subject) return toPublicId("invite", subject.inviteId);
  return toPublicId("workspace", subject.workspaceId);
};

/**
 * One line of the audit log (#10): who did what, to whom and when. Ids only: the email and the name of the
 * people stay out (ADR-0014). `fields` adds what the action changed, such as the new role.
 */
export function audit(
  deps: Pick<Deps, "logger" | "clock">,
  actor: Pick<AuthContext, "userId" | "workspaceId">,
  action: AuditAction,
  subject: AuditSubject,
  fields: Record<string, string> = {},
): void {
  deps.logger.info("audit", {
    action,
    actorId: toPublicId("user", actor.userId),
    workspaceId: toPublicId("workspace", actor.workspaceId),
    subjectId: subjectIdOf(subject),
    at: deps.clock.now().toISOString(),
    ...fields,
  });
}
