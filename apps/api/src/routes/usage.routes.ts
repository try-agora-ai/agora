import { toPublicId, WorkspaceUsageQuery, type WorkspaceUsageResponse } from "@agora/contracts";
import { type Deps, getWorkspaceUsage, withAgentLibrary } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

/** Manage → Usage (#949): what the workspace's runs of a period cost; read only, sums and names, never a message. */
export const usageRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    // Whoever does not see Usage (an Owner or a Manager, ADR-0107) finds none, as for a page that does not exist.
    .get(
      // Stryker disable next-line StringLiteral: mounted at /usage, "/" and "" are the same path to Hono (both answer /usage and refuse /usage/).
      "/",
      validate("query", WorkspaceUsageQuery),
      async (c) => {
        const query = c.req.valid("query");
        const result = await getWorkspaceUsage(withAgentLibrary(deps), c.get("auth"), {
          from: new Date(query.from),
          to: new Date(query.to),
          timeZone: query.timeZone,
        });
        if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
        const { total, agents, people, days } = result.value;
        const body: WorkspaceUsageResponse = {
          total,
          agents: agents.map((agent) => ({ ...agent, agentId: toPublicId("agent", agent.agentId) })),
          people: people.map((person) => ({ ...person, userId: toPublicId("user", person.userId) })),
          days,
        };
        return c.json(body, 200);
      },
    );
