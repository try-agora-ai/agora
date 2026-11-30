import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { type ApprovalActor, canDecideApproval } from "./can-decide-approval.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/**
 * Launch pack (ADR-0119): whether the actor makes a standing "Always allow" from a write they approve, and whether a
 * rule made before still approves a new request in a Room (the rule's creator as the actor, with their facts there now).
 * Only who could approve that write by hand may: an active member of the Room, never an agent, and on a personal Tool
 * only the owner of the account, so a rule never approves a write with someone else's own account. A request for an
 * account (`kind: "account"`, ADR-0078) is never a rule's, and neither is a write of an archived Room. ADR-0168: nor a
 * sensitive operation, which asks a person every time.
 */
export function canMakeApprovalRule(
  actor: ApprovalActor,
  facts: RoomAccessFacts & { archived: boolean },
  write: { accountOwner: string | null; kind: "write" | "account"; sensitive?: boolean },
): boolean {
  if (write.kind !== "write" || facts.archived || write.sensitive === true) return false;
  return canDecideApproval(actor, facts, { accountOwner: write.accountOwner, kind: "write", decision: "approve" });
}

/**
 * Launch pack (ADR-0119): whether the person sees and revokes a standing rule: who made it, or an Owner of the workspace,
 * who answers for every agent's writes.
 */
export function canRevokeApprovalRule(person: { userId: string; role: WorkspaceRole }, rule: { createdBy: string }) {
  return person.role === "owner" || person.userId === rule.createdBy;
}
