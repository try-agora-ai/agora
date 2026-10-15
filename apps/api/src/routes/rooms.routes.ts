import {
  CreateRoomBody,
  fromPublicId,
  PostMessageBody,
  type RoomCreatedResponse,
  type RoomEvent as RoomEventDto,
  RoomEventsQuery,
  type RoomEventsResponse,
  RoomParam,
  type RoomResponse,
  toPublicId,
} from "@agora/contracts";
import {
  createRoom,
  type Deps,
  getRoom,
  listRoomEvents,
  listRooms,
  postMessage,
  type RoomDetail,
  type RoomEvent,
  type RoomView,
} from "@agora/domain";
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

export function toRoomEventDto(event: RoomEvent): RoomEventDto {
  const base = {
    seq: event.seq,
    eventId: event.eventId,
    author: { type: event.author.type, id: toPublicId("user", event.author.id) },
    createdAt: event.createdAt.toISOString(),
  };
  if (event.type === "message.posted") return { ...base, type: event.type, payload: { text: event.payload.text } };
  return {
    ...base,
    type: event.type,
    payload: { userId: toPublicId("user", event.payload.userId), name: event.payload.name },
  };
}

const NOT_FOUND = { status: 404, code: "not_found", title: "Not found" } as const;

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
      if (!result.ok) return problem(c, NOT_FOUND);
      return c.json(toRoomDto(result.value), 200);
    })
    .post("/:roomId/messages", validate("param", RoomParam), validate("json", PostMessageBody), async (c) => {
      const roomId = fromPublicId("room", c.req.valid("param").roomId) ?? "";
      const result = await postMessage({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId,
        ...c.req.valid("json"),
      });
      if (!result.ok) {
        switch (result.error.code) {
          case "room_not_found":
            return problem(c, NOT_FOUND);
          case "message_text_required":
            return problem(c, {
              status: 400,
              code: "validation_failed",
              title: "Invalid request",
              detail: "text: Write a message before sending it.",
            });
          case "message_text_too_long":
            return problem(c, {
              status: 400,
              code: "validation_failed",
              title: "Invalid request",
              detail: "text: Use at most 20,000 characters in a message.",
            });
          default:
            return assertNever(result.error);
        }
      }
      // A retry with an event_id the Room already has created nothing: 200 with the stored event.
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    })
    .get("/:roomId/events", validate("param", RoomParam), validate("query", RoomEventsQuery), async (c) => {
      const roomId = fromPublicId("room", c.req.valid("param").roomId) ?? "";
      const result = await listRoomEvents({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId,
        ...c.req.valid("query"),
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      const page: RoomEventsResponse = {
        events: result.value.events.map(toRoomEventDto),
        lastSeq: result.value.lastSeq,
      };
      return c.json(page, 200);
    });
