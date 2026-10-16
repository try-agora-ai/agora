import {
  AccessLogQuery,
  type AccessLogResponse,
  AddRoomMemberBody,
  type AllRoomsResponse,
  ChangeRoomMemberRoleBody,
  CreateRoomBody,
  fromPublicId,
  JoinRoomBody,
  PostMessageBody,
  RemoveRoomMemberBody,
  RenameRoomBody,
  type RoomCandidatesResponse,
  type RoomCreatedResponse,
  type RoomEvent as RoomEventDto,
  RoomEventsQuery,
  type RoomEventsResponse,
  RoomMemberParam,
  RoomParam,
  type RoomResponse,
  toPublicId,
} from "@agora/contracts";
import {
  addRoomMember,
  changeMemberRole,
  createRoom,
  type Deps,
  getRoom,
  joinRoom,
  listAccessLog,
  listAllRooms,
  listRoomCandidates,
  listRoomEvents,
  listRooms,
  postMessage,
  type RoomDetail,
  type RoomEvent,
  type RoomView,
  removeRoomMember,
  renameRoom,
} from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { type ProblemInput, problem } from "../http/problem.ts";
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
  if (event.type === "room.renamed") return { ...base, type: event.type, payload: { name: event.payload.name } };
  return {
    ...base,
    type: event.type,
    payload: { userId: toPublicId("user", event.payload.userId), name: event.payload.name },
  };
}

const NOT_FOUND = { status: 404, code: "not_found", title: "Not found" } as const;
// #162: says neither who wrote the stored event nor what it is.
const EVENT_ID_CONFLICT = {
  status: 409,
  code: "event_id_conflict",
  title: "Event id already used",
  detail: "This eventId was already used in the Room. Send the change with a new eventId.",
} as const;

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

type MemberChangeError = Exclude<
  Awaited<
    | ReturnType<typeof addRoomMember>
    | ReturnType<typeof changeMemberRole>
    | ReturnType<typeof removeRoomMember>
    | ReturnType<typeof joinRoom>
  >,
  { ok: true }
>["error"];

function memberChangeProblem(error: MemberChangeError): ProblemInput<404 | 403 | 409> {
  switch (error.code) {
    case "room_not_found":
      return NOT_FOUND;
    case "person_not_found":
      return { status: 404, code: "not_found", title: "Not found", detail: "This person is not in your workspace." };
    case "member_not_found":
      return { status: 404, code: "not_found", title: "Not found", detail: "This person is not in the Room." };
    case "not_room_admin":
      return { status: 403, code: "forbidden", title: "Forbidden", detail: "Only admins of the Room can do this." };
    case "not_owner":
      return {
        status: 403,
        code: "forbidden",
        title: "Forbidden",
        detail: "Only workspace Owners can join a Room on their own. Ask an admin of the Room to add you.",
      };
    case "already_a_member":
      return {
        status: 409,
        code: "already_a_member",
        title: "Already a member",
        detail: "This person is already in the Room.",
      };
    case "role_unchanged":
      return {
        status: 409,
        code: "role_unchanged",
        title: "Role unchanged",
        detail: "The person already has this role.",
      };
    case "last_admin":
      return {
        status: 409,
        code: "last_admin",
        title: "Last admin",
        detail: "A Room always keeps an admin. Make another member an admin first.",
      };
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    default:
      return assertNever(error);
  }
}

/** A member of the workspace knows Rooms exist: 403, as for Members (#10), not 404. */
const OWNERS_ONLY = {
  status: 403,
  code: "forbidden",
  title: "Forbidden",
  detail: "Only workspace Owners see all the Rooms of the workspace.",
} as const;

type RenameRoomError = Exclude<Awaited<ReturnType<typeof renameRoom>>, { ok: true }>["error"];

function renameRoomProblem(error: RenameRoomError): ProblemInput<400 | 403 | 404 | 409> {
  switch (error.code) {
    case "room_not_found":
      return NOT_FOUND;
    case "not_room_admin":
      return { status: 403, code: "forbidden", title: "Forbidden", detail: "Only admins of the Room can rename it." };
    case "room_name_required":
      return {
        status: 400,
        code: "validation_failed",
        title: "Invalid request",
        detail: "name: Enter a name for the Room.",
      };
    case "room_name_too_long":
      return {
        status: 400,
        code: "validation_failed",
        title: "Invalid request",
        detail: "name: Use at most 80 characters for the Room name.",
      };
    case "room_name_unchanged":
      return {
        status: 409,
        code: "room_name_unchanged",
        title: "Name unchanged",
        detail: "The Room already has this name.",
      };
    case "event_id_conflict":
      return EVENT_ID_CONFLICT;
    default:
      return assertNever(error);
  }
}

/** The public ids of a member route, already checked by the schema: the conversion cannot fail here. */
const memberIds = (param: { roomId: string; userId: string }) => ({
  roomId: fromPublicId("room", param.roomId) ?? "",
  userId: fromPublicId("user", param.userId) ?? "",
});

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
          // Removed from the workspace while the request ran: the same answer as their next request gets.
          case "not_in_workspace":
            return problem(c, { status: 401, code: "unauthorized", title: "Sign in to continue" });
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
    // Literal paths before "/:roomId", which would take them as a Room id (skill arquitetura).
    .get("/all", async (c) => {
      const result = await listAllRooms(deps, c.get("auth"));
      if (!result.ok) return problem(c, OWNERS_ONLY);
      const body: AllRoomsResponse = {
        rooms: result.value.map((room) => ({
          ...toRoomSummaryDto(room),
          admins: room.admins.map((admin) => ({ userId: toPublicId("user", admin.userId), name: admin.name })),
          memberCount: room.memberCount,
          isMember: room.isMember,
        })),
      };
      return c.json(body, 200);
    })
    .get("/access-log", validate("query", AccessLogQuery), async (c) => {
      const query = c.req.valid("query");
      const result = await listAccessLog(deps, c.get("auth"), {
        roomId: query.roomId === undefined ? undefined : fromPublicId("room", query.roomId),
        userId: query.userId === undefined ? undefined : fromPublicId("user", query.userId),
      });
      if (!result.ok) return problem(c, OWNERS_ONLY);
      const body: AccessLogResponse = {
        entries: result.value.entries.map((entry) => ({
          userId: toPublicId("user", entry.userId),
          ownerName: entry.ownerName,
          roomId: toPublicId("room", entry.roomId),
          roomName: entry.roomName,
          openedAt: entry.openedAt.toISOString(),
        })),
        owners: result.value.owners.map((owner) => ({ userId: toPublicId("user", owner.userId), name: owner.name })),
      };
      return c.json(body, 200);
    })
    .get("/:roomId", validate("param", RoomParam), async (c) => {
      // The schema already checked the prefix; the conversion cannot fail here.
      const roomId = fromPublicId("room", c.req.valid("param").roomId) ?? "";
      const result = await getRoom({ ...deps, logger: c.get("logger") }, c.get("auth"), roomId);
      if (!result.ok) return problem(c, NOT_FOUND);
      return c.json(toRoomDto(result.value), 200);
    })
    .patch("/:roomId", validate("param", RoomParam), validate("json", RenameRoomBody), async (c) => {
      const result = await renameRoom({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        ...c.req.valid("json"),
      });
      if (!result.ok) return problem(c, renameRoomProblem(result.error));
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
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
          // An Owner reads the Room without being a member (#21): they see it, so 403, not 404.
          case "not_a_member":
            return problem(c, {
              status: 403,
              code: "forbidden",
              title: "Forbidden",
              detail: "Join the Room to write in it.",
            });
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
          case "event_id_conflict":
            return problem(c, EVENT_ID_CONFLICT);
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
    })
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
