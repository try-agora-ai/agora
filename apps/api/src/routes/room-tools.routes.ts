import { fromPublicId, RoomParam, type RoomToolListResponse, toPublicId } from "@agora/contracts";
import { type Deps, listRoomSettingsTools } from "@agora/domain";
import { Hono } from "hono";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { NOT_FOUND } from "./rooms.problems.ts";

/** The Tools of a Room's agents, read only (#422). Mounted only by `roomRoutes`, behind its session and workspace check. */
export const roomToolRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>().get("/:roomId/tools", validate("param", RoomParam), async (c) => {
    const result = await listRoomSettingsTools(
      { ...deps, logger: c.get("logger") },
      c.get("auth"),
      // The schema already checked the prefix; the conversion cannot fail here.
      fromPublicId("room", c.req.valid("param").roomId) ?? "",
    );
    if (!result.ok) return problem(c, NOT_FOUND);
    const body: RoomToolListResponse = {
      canManageTools: result.value.canManageTools,
      tools: result.value.tools.map((tool) => ({
        id: toPublicId("tool", tool.id),
        name: tool.name,
        agents: tool.agents.map((agent) => ({ id: toPublicId("agent", agent.agentId), name: agent.name })),
        read: tool.read,
        needsApproval: tool.needsApproval,
        filtered: tool.refusal,
      })),
    };
    return c.json(body, 200);
  });
