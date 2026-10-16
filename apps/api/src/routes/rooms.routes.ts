import {
  CreateRoomBody,
  fromPublicId,
  MarkRoomReadBody,
  PostMessageBody,
  RenameRoomBody,
  RoomEventsQuery,
  type RoomEventsResponse,
  type RoomListResponse,
  RoomParam,
} from "@agora/contracts";
import {
  createRoom,
  type Deps,
  getRoom,
  listRoomEvents,
  listRooms,
  markRoomRead,
  postMessageAndRequestRuns,
  renameRoom,
} from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { roomAgentRoutes } from "./room-agents.routes.ts";
import { roomMemberRoutes } from "./room-members.routes.ts";
import { fromMentionDto, toMentionDto, toRoomDto, toRoomEventDto, toRoomSummaryDto } from "./rooms.dto.ts";
import { assertNever, EVENT_ID_CONFLICT, NOT_FOUND, renameRoomProblem } from "./rooms.problems.ts";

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
      const result = await postMessageAndRequestRuns({ ...deps, logger: c.get("logger") }, c.get("auth"), {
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
    // #17: the person saw the Room up to `seq`; the stored value only grows.
    .post("/:roomId/read", validate("param", RoomParam), validate("json", MarkRoomReadBody), async (c) => {
      const result = await markRoomRead({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        seq: c.req.valid("json").seq,
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      return c.body(null, 204);
    })
    // The sub-apps sit behind the session and workspace check above.
    .route("/", roomAgentRoutes(deps))
    .route("/", roomMemberRoutes(deps));
