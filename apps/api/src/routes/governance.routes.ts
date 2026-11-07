import { GovernanceBody, type GovernanceResponse, toPublicId } from "@agora/contracts";
import { type CreationOption, type Deps, type GovernanceView, getGovernance, setGovernance } from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { groupIdOf, groupProblem } from "./groups.routes.ts";

const toOptionDto = (option: CreationOption) => ({
  rule: option.rule,
  groups: option.groups.map((group) => ({ id: toPublicId("group", group.id), name: group.name })),
});

const toGovernanceDto = (governance: GovernanceView): GovernanceResponse => ({
  agentCreation: toOptionDto(governance.agentCreation),
  skillCreation: toOptionDto(governance.skillCreation),
});

const toChoice = (choice: NonNullable<GovernanceBody["agentCreation"]> | undefined) =>
  choice && { rule: choice.rule, groupIds: choice.groupIds.map((groupId) => groupIdOf({ groupId })) };

/** A member is in the workspace and knows it has rules: 403, not 404, as Members (#10). */
const forbidden = (c: Context) =>
  problem(c, { status: 403, code: "forbidden", title: "Only Owners can manage the workspace's governance" });

/** Manage → Governance (#948, #996): who can create agents and Skills, read and changed by Owners. */
export const governanceRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    // "" and "/" route the same under "/governance"; "" leaves no equivalent mutant (as conversations.routes.ts).
    .get("", async (c) => {
      const result = await getGovernance(deps, c.get("auth"));
      if (!result.ok) return forbidden(c);
      return c.json(toGovernanceDto(result.value), 200);
    })
    .put("", validate("json", GovernanceBody), async (c) => {
      const body = c.req.valid("json");
      const agentCreation = toChoice(body.agentCreation);
      const skillCreation = toChoice(body.skillCreation);
      const result = await setGovernance({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        ...(agentCreation && { agentCreation }),
        ...(skillCreation && { skillCreation }),
      });
      if (result.ok) return c.json(toGovernanceDto(result.value), 200);
      if (result.error.code === "forbidden") return forbidden(c);
      return groupProblem(c, result.error);
    });
