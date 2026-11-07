import {
  AddRoomAgentBody,
  fromPublicId,
  RemoveRoomAgentBody,
  type RoomAgentEntryResponse,
  type RoomAgentKnowledgeResponse,
  RoomAgentParam,
  RoomParam,
  toPublicId,
} from "@agora/contracts";
import {
  addRoomAgent,
  type Deps,
  listRoomAgentKnowledge,
  previewRoomAgentEntry,
  removeRoomAgent,
  withAgentLibrary,
} from "@agora/domain";
import { Hono } from "hono";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { toMissingKnowledgeAccessDto } from "./agent-knowledge.dto.ts";
import { toRoomEventDto } from "./rooms.dto.ts";
import { roomAgentProblem } from "./rooms.problems.ts";

/** The public ids of an agent route, already checked by the schema: the conversion cannot fail here. */
const agentIds = (param: { roomId: string; agentId: string }) => ({
  roomId: fromPublicId("room", param.roomId) ?? "",
  agentId: fromPublicId("agent", param.agentId) ?? "",
});

/**
 * The agents of a Room (#17). Mounted only by `roomRoutes`, behind its session and workspace check. #754: an agent
 * brings its Collections in and takes them out, as the Library hands them (`withAgentLibrary`).
 */
export const roomAgentRoutes = (base: Deps) => {
  const deps = withAgentLibrary(base);
  return (
    new Hono<WorkspaceEnv>()
      .get("/:roomId/agent-knowledge", validate("param", RoomParam), async (c) => {
        const roomId = c.req.valid("param").roomId;
        const result = await listRoomAgentKnowledge(
          { ...deps, logger: c.get("logger") },
          c.get("auth"),
          fromPublicId("room", roomId) ?? roomId,
        );
        if (!result.ok) return problem(c, roomAgentProblem(result.error));
        const body: RoomAgentKnowledgeResponse = {
          agents: result.value.agents.map((agent) => ({
            agentId: toPublicId("agent", agent.agentId),
            name: agent.name,
            archived: agent.archived,
            status: agent.status,
            missingAccess: agent.missingAccess.map(toMissingKnowledgeAccessDto),
          })),
        };
        return c.json(body, 200);
      })
      // #945: before an admin confirms adding the agent, who in the Room does not read what it knows.
      .get("/:roomId/agents/:agentId/entry", validate("param", RoomAgentParam), async (c) => {
        const result = await previewRoomAgentEntry(
          { ...deps, logger: c.get("logger") },
          c.get("auth"),
          agentIds(c.req.valid("param")),
        );
        if (!result.ok) return problem(c, roomAgentProblem(result.error));
        const body: RoomAgentEntryResponse = {
          missingAccess: result.value.missingAccess.map(toMissingKnowledgeAccessDto),
        };
        return c.json(body, 200);
      })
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
      )
  );
};
