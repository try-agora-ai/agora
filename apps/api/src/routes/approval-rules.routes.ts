import {
  ApprovalRuleListQuery,
  type ApprovalRuleListResponse,
  ApprovalRuleParam,
  fromPublicId,
  toPublicId,
} from "@agora/contracts";
import { type ApprovalRuleView, type Deps, listApprovalRules, revokeApprovalRule } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const toRuleDto = (rule: ApprovalRuleView): ApprovalRuleListResponse["rules"][number] => ({
  id: toPublicId("approvalRule", rule.id),
  agent: { id: toPublicId("agent", rule.agent.id), name: rule.agent.name },
  tool: { id: toPublicId("tool", rule.tool.id), name: rule.tool.name },
  operation: rule.operation,
  room: rule.room && { id: toPublicId("room", rule.room.id), name: rule.room.name },
  createdBy: { id: toPublicId("user", rule.createdBy.id), name: rule.createdBy.name },
  createdAt: rule.createdAt.toISOString(),
  canRevoke: rule.canRevoke,
});

/**
 * Launch pack (ADR-0117): the standing "Always allow" rules, made from an approval in a Room (`POST …/decision` with
 * `alwaysAllow`): listed for who made them and for Owners, and revoked by them.
 */
export const approvalRuleRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("", validate("query", ApprovalRuleListQuery), async (c) => {
      const { agentId } = c.req.valid("query");
      const rules = await listApprovalRules({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        // An id of another kind finds no agent: an empty list, as an agent with no rules.
        agentId: agentId === undefined ? undefined : (fromPublicId("agent", agentId) ?? ""),
      });
      const body: ApprovalRuleListResponse = { rules: rules.map(toRuleDto) };
      return c.json(body, 200);
    })
    .delete("/:ruleId", validate("param", ApprovalRuleParam), async (c) => {
      const result = await revokeApprovalRule({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        ruleId: fromPublicId("approvalRule", c.req.valid("param").ruleId) ?? "",
      });
      if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Rule not found" });
      return c.body(null, 204);
    });
