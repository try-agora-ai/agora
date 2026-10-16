import { AddRoomAgentBody, fromPublicId, RemoveRoomAgentBody, RoomAgentParam, RoomParam } from "@agora/contracts";
import { addRoomAgent, type Deps, removeRoomAgent } from "@agora/domain";
import { Hono } from "hono";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { toRoomEventDto } from "./rooms.dto.ts";
import { roomAgentProblem } from "./rooms.problems.ts";

/** The public ids of an agent route, already checked by the schema: the conversion cannot fail here. */
const agentIds = (param: { roomId: string; agentId: string }) => ({
  roomId: fromPublicId("room", param.roomId) ?? "",
  agentId: fromPublicId("agent", param.agentId) ?? "",
});

/** The agents of a Room (#17). Mounted only by `roomRoutes`, behind its session and workspace check. */
export const roomAgentRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    .post("/:roomId/agents", validate("param", RoomParam), validate("json", AddRoomAgentBody), async (c) => {
      const body = c.req.valid("json");
      const result = await addRoomAgent({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        eventId: body.eventId,
        agentId: fromPublicId("agent", body.agentId) ?? "",
      });
      if (!result.ok) return problem(c, roomAgentProblem(result.error));
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    })
    .delete(
      "/:roomId/agents/:agentId",
      validate("param", RoomAgentParam),
      validate("json", RemoveRoomAgentBody),
      async (c) => {
        const result = await removeRoomAgent({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          ...agentIds(c.req.valid("param")),
          ...c.req.valid("json"),
        });
        if (!result.ok) return problem(c, roomAgentProblem(result.error));
        return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
      },
    );
