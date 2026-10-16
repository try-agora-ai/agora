import {
  AddRoomAgentBody,
  AddRoomMemberBody,
  ChangeRoomMemberRoleBody,
  CreateRoomBody,
  fromPublicId,
  MarkRoomReadBody,
  PostMessageBody,
  RemoveRoomAgentBody,
  RemoveRoomMemberBody,
  RenameRoomBody,
  RoomAgentParam,
  type RoomCandidatesResponse,
  type RoomCreatedResponse,
  type RoomEvent as RoomEventDto,
  RoomEventsQuery,
  type RoomEventsResponse,
  type RoomListResponse,
  RoomMemberParam,
  RoomParam,
  type RoomResponse,
  toPublicId,
} from "@agora/contracts";
import {
  addRoomAgent,
  addRoomMember,
  changeMemberRole,
  createRoom,
  type Deps,
  getRoom,
  listRoomCandidates,
  listRoomEvents,
  listRooms,
  type Mention,
  markRoomRead,
  postMessage,
  type RoomDetail,
  type RoomEvent,
  type RoomView,
  removeRoomAgent,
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
  agents: room.agents.map((agent) => ({
    agentId: toPublicId("agent", agent.agentId),
    name: agent.name,
    archived: agent.archived,
  })),
});

const toMentionDto = <M extends Mention>(mention: M): M => ({ ...mention, id: toPublicId(mention.type, mention.id) });

/** The database form of a mention; `undefined` when its id is not of its type. */
function fromMentionDto<M extends { type: Mention["type"]; id: string }>(mention: M): M | undefined {
  const id = fromPublicId(mention.type, mention.id);
  return id === undefined ? undefined : { ...mention, id };
}

export function toRoomEventDto(event: RoomEvent): RoomEventDto {
  const base = {
    seq: event.seq,
    eventId: event.eventId,
    author: { type: event.author.type, id: toPublicId("user", event.author.id) },
    createdAt: event.createdAt.toISOString(),
  };
  switch (event.type) {
    case "message.posted": {
      const { text, mentions, mentionSpans } = event.payload;
      // A message without mentions answers only its text, as before #17.
      if (mentions === undefined) return { ...base, type: event.type, payload: { text } };
      return {
        ...base,
        type: event.type,
        payload: { text, mentions: mentions.map(toMentionDto), mentionSpans: (mentionSpans ?? []).map(toMentionDto) },
      };
    }
    case "room.renamed":
      return { ...base, type: event.type, payload: { name: event.payload.name } };
    case "agent.added":
    case "agent.removed":
      return {
        ...base,
        type: event.type,
        payload: { agentId: toPublicId("agent", event.payload.agentId), name: event.payload.name },
      };
    default:
      return {
        ...base,
        type: event.type,
        payload: { userId: toPublicId("user", event.payload.userId), name: event.payload.name },
      };
  }
}

const NOT_FOUND = { status: 404, code: "not_found", title: "Not found" } as const;

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

type MemberChangeError = Exclude<
  Awaited<ReturnType<typeof addRoomMember> | ReturnType<typeof changeMemberRole> | ReturnType<typeof removeRoomMember>>,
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
    default:
      return assertNever(error);
  }
}

type RoomAgentError = Exclude<
  Awaited<ReturnType<typeof addRoomAgent> | ReturnType<typeof removeRoomAgent>>,
  { ok: true }
>["error"];

function roomAgentProblem(error: RoomAgentError): ProblemInput<404 | 403 | 409> {
  switch (error.code) {
    case "room_not_found":
      return NOT_FOUND;
    case "agent_not_found":
      return { status: 404, code: "not_found", title: "Not found", detail: "This agent is not in your workspace." };
    case "agent_not_in_room":
      return { status: 404, code: "not_found", title: "Not found", detail: "This agent is not in the Room." };
    case "not_room_admin":
      return { status: 403, code: "forbidden", title: "Forbidden", detail: "Only admins of the Room can do this." };
    case "agent_archived":
      return {
        status: 409,
        code: "agent_archived",
        title: "Agent archived",
        detail: "This agent is archived. Restore it in Library before adding it.",
      };
    case "agent_already_in_room":
      return {
        status: 409,
        code: "already_a_member",
        title: "Already in the Room",
        detail: "This agent is already in the Room.",
      };
    default:
      return assertNever(error);
  }
}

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
    default:
      return assertNever(error);
  }
}

/** The public ids of an agent route, already checked by the schema: the conversion cannot fail here. */
const agentIds = (param: { roomId: string; agentId: string }) => ({
  roomId: fromPublicId("room", param.roomId) ?? "",
  agentId: fromPublicId("agent", param.agentId) ?? "",
});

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
      const body: RoomListResponse = {
        rooms: rooms.map((room) => ({ ...toRoomSummaryDto(room), mentioned: room.mentioned })),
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
      const { eventId, text, mentions, mentionSpans } = c.req.valid("json");
      // The schema checked each mention's id against its type, and each place against a listed mention.
      const result = await postMessage({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId,
        eventId,
        text,
        mentions: mentions.flatMap((mention) => fromMentionDto(mention) ?? []),
        mentionSpans: mentionSpans.flatMap((span) => fromMentionDto(span) ?? []),
      });
      if (!result.ok) {
        switch (result.error.code) {
          case "room_not_found":
            return problem(c, NOT_FOUND);
          case "mention_not_available": {
            const { mention } = result.error;
            return problem(c, {
              status: 409,
              code: "mention_not_available",
              title: "Mention not available",
              detail:
                mention.type === "agent"
                  ? "This agent is no longer in the Room, or was archived."
                  : "This person is no longer in the Room.",
              mention: toMentionDto(mention),
            });
          }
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
    })
    // #17: the person saw the Room up to `seq`; the stored value only grows.
    .post("/:roomId/read", validate("param", RoomParam), validate("json", MarkRoomReadBody), async (c) => {
      const result = await markRoomRead({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        seq: c.req.valid("json").seq,
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      return c.body(null, 204);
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
