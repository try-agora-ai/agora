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
  | "member.removed";

/** The person or invite an action was about. */
type AuditSubject = { userId: string } | { inviteId: string };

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
    subjectId: "userId" in subject ? toPublicId("user", subject.userId) : toPublicId("invite", subject.inviteId),
    at: deps.clock.now().toISOString(),
    ...fields,
  });
}
