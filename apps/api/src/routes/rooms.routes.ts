import {
  CreateRoomBody,
  fromPublicId,
  type RoomCreatedResponse,
  RoomParam,
  type RoomResponse,
  toPublicId,
} from "@agora/contracts";
import { createRoom, type Deps, getRoom, listRooms, type RoomDetail, type RoomView } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const toRoomSummaryDto = (room: RoomView): RoomCreatedResponse => ({
  id: toPublicId("room", room.id),
  name: room.name,
  createdAt: room.createdAt.toISOString(),
});

const toRoomDto = (room: RoomDetail): RoomResponse => ({
  ...toRoomSummaryDto(room),
  members: room.members.map((member) => ({
    userId: toPublicId("user", member.userId),
    name: member.name,
    role: member.role,
  })),
});

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

export const roomRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .post("/", validate("json", CreateRoomBody), async (c) => {
      const result = await createRoom({ ...deps, logger: c.get("logger") }, c.get("auth"), c.req.valid("json"));
      if (!result.ok) {
        switch (result.error.code) {
          case "room_name_required":
            return problem(c, {
              status: 400,
              code: "validation_failed",
              title: "Invalid request",
              detail: "name: Enter a name for the Room.",
            });
          case "room_name_too_long":
            return problem(c, {
              status: 400,
              code: "validation_failed",
              title: "Invalid request",
              detail: "name: Use at most 80 characters for the Room name.",
            });
          default:
            return assertNever(result.error);
        }
      }
      return c.json(toRoomSummaryDto(result.value), 201);
    })
    .get("/", async (c) => {
      const rooms = await listRooms(deps, c.get("auth"));
      return c.json({ rooms: rooms.map(toRoomSummaryDto) }, 200);
    })
    .get("/:roomId", validate("param", RoomParam), async (c) => {
      // The schema already checked the prefix; the conversion cannot fail here.
      const roomId = fromPublicId("room", c.req.valid("param").roomId) ?? "";
      const result = await getRoom({ ...deps, logger: c.get("logger") }, c.get("auth"), roomId);
      if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
      return c.json(toRoomDto(result.value), 200);
    });
