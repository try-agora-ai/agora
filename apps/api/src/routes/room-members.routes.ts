import {
  AddRoomMemberBody,
  ChangeRoomMemberRoleBody,
  fromPublicId,
  JoinRoomBody,
  RemoveRoomMemberBody,
  type RoomCandidatesResponse,
  RoomMemberParam,
  RoomParam,
  toPublicId,
} from "@agora/contracts";
import {
  addRoomMember,
  changeMemberRole,
  type Deps,
  joinRoom,
  listRoomCandidates,
  removeRoomMember,
} from "@agora/domain";
import { Hono } from "hono";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { toRoomEventDto } from "./rooms.dto.ts";
import { memberChangeProblem } from "./rooms.problems.ts";

/** The public ids of a member route, already checked by the schema: the conversion cannot fail here. */
const memberIds = (param: { roomId: string; userId: string }) => ({
  roomId: fromPublicId("room", param.roomId) ?? "",
  userId: fromPublicId("user", param.userId) ?? "",
});

/** The members of a Room (#14, #21). Mounted only by `roomRoutes`, behind its session and workspace check. */
export const roomMemberRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    .get("/:roomId/candidates", validate("param", RoomParam), async (c) => {
      const roomId = fromPublicId("room", c.req.valid("param").roomId) ?? "";
      const result = await listRoomCandidates({ ...deps, logger: c.get("logger") }, c.get("auth"), roomId);
      if (!result.ok) return problem(c, memberChangeProblem(result.error));
      const body: RoomCandidatesResponse = {
        people: result.value.map((person) => ({
          userId: toPublicId("user", person.id),
          name: person.name,
          email: person.email,
        })),
      };
      return c.json(body, 200);
    })
    // "Join Room" (#21): an Owner who reads the Room adds themself, without an admin.
    .post("/:roomId/join", validate("param", RoomParam), validate("json", JoinRoomBody), async (c) => {
      const result = await joinRoom({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        eventId: c.req.valid("json").eventId,
      });
      if (!result.ok) return problem(c, memberChangeProblem(result.error));
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    })
    .post("/:roomId/members", validate("param", RoomParam), validate("json", AddRoomMemberBody), async (c) => {
      const body = c.req.valid("json");
      const result = await addRoomMember({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        eventId: body.eventId,
        userId: fromPublicId("user", body.userId) ?? "",
      });
      if (!result.ok) return problem(c, memberChangeProblem(result.error));
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    })
    .patch(
      "/:roomId/members/:userId",
      validate("param", RoomMemberParam),
      validate("json", ChangeRoomMemberRoleBody),
      async (c) => {
        const result = await changeMemberRole({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          ...memberIds(c.req.valid("param")),
          ...c.req.valid("json"),
        });
        if (!result.ok) return problem(c, memberChangeProblem(result.error));
        return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
      },
    )
    .delete(
      "/:roomId/members/:userId",
      validate("param", RoomMemberParam),
      validate("json", RemoveRoomMemberBody),
      async (c) => {
        const result = await removeRoomMember({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          ...memberIds(c.req.valid("param")),
          ...c.req.valid("json"),
        });
        if (!result.ok) return problem(c, memberChangeProblem(result.error));
        return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
      },
    );
