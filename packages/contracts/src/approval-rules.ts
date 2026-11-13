import { z } from "zod";
import { AgentId, ApprovalRuleId, RoomId, ToolId, UserId } from "./ids.ts";

/**
 * Launch pack (ADR-0119): a standing "Always allow" of an agent's operation of a Tool, in one Room (`room`) or in every
 * Room (`null`): who made it and when. The Room's name is given only to who reads it; to anyone else it is `null`, and
 * the rule still says it is for one Room.
 */
const ApprovalRuleResponse = z.strictObject({
  id: ApprovalRuleId,
  agent: z.strictObject({ id: AgentId, name: z.string() }),
  tool: z.strictObject({ id: ToolId, name: z.string() }),
  operation: z.string(),
  room: z.strictObject({ id: RoomId, name: z.string().nullable() }).nullable(),
  createdBy: z.strictObject({ id: UserId, name: z.string().nullable() }),
  createdAt: z.iso.datetime(),
  /** Whether the reader may revoke it: who made it, or an Owner. */
  canRevoke: z.boolean(),
});

/** Response of `GET /approval-rules`: the active rules the reader may see, the newest first. */
export const ApprovalRuleListResponse = z.strictObject({ rules: z.array(ApprovalRuleResponse) });
export type ApprovalRuleListResponse = z.infer<typeof ApprovalRuleListResponse>;

/** Query of `GET /approval-rules`: only one agent's rules, when given. */
export const ApprovalRuleListQuery = z.strictObject({ agentId: AgentId.optional() });

/** The rule of `DELETE /approval-rules/:ruleId`, which revokes it. */
export const ApprovalRuleParam = z.strictObject({ ruleId: ApprovalRuleId });
