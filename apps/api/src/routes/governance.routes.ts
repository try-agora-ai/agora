import { GovernanceBody, type GovernanceResponse } from "@agora/contracts";
import { type Deps, type GovernanceView, getGovernance, setAgentCreation } from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const toGovernanceDto = (governance: GovernanceView): GovernanceResponse => ({
  agentCreation: governance.agentCreation,
});

/** A member is in the workspace and knows it has rules: 403, not 404, as Members (#10). */
const forbidden = (c: Context) =>
  problem(c, { status: 403, code: "forbidden", title: "Only Owners can manage the workspace's governance" });

/** Manage → Governance (#948): "Who can create agents", read and changed by Owners. */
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
      const result = await setAgentCreation(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        c.req.valid("json").agentCreation,
      );
      if (!result.ok) return forbidden(c);
      return c.json(toGovernanceDto(result.value), 200);
    });
