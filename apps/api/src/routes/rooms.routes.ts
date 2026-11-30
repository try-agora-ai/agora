import {
  AccessLogQuery,
  type AccessLogResponse,
  type AllRoomsResponse,
  CreateRoomBody,
  fromPublicId,
  MarkRoomReadBody,
  PostMessageBody,
  RenameRoomBody,
  RoomArchiveBody,
  RoomEventsQuery,
  type RoomEventsResponse,
  RoomListQuery,
  type RoomListResponse,
  RoomParam,
  RoomTurnTakingBody,
  RoomWelcomeBody,
  toPublicId,
  WorkSearchQuery,
  type WorkSearchResponse,
} from "@agora/contracts";
import {
  archiveRoomStoppingRuns,
  changeRoomTurnTaking,
  changeRoomWelcome,
  createRoom,
  type Deps,
  getRoom,
  listAccessLog,
  listAllRooms,
  listRoomEvents,
  listRoomsWithApprovals,
  markRoomRead,
  mayTalkToAgent,
  postMessageAndRequestRuns,
  readableCollections,
  renameRoom,
  restoreRoom,
  searchWork,
  toolAccountLabels,
} from "@agora/domain";
import { recordWorkSearch } from "@agora/telemetry";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { roomAgentRoutes } from "./room-agents.routes.ts";
import { roomAttachmentRoutes } from "./room-attachments.routes.ts";
import { roomCallRoutes } from "./room-calls.routes.ts";
import { roomCitationRoutes } from "./room-citations.routes.ts";
import { roomCollectionRoutes } from "./room-collections.routes.ts";
import { roomDraftRewriteRoutes } from "./room-draft-rewrites.routes.ts";
import { roomMemberRoutes } from "./room-members.routes.ts";
import { roomMemoryRoutes } from "./room-memory.routes.ts";
import { roomReactionRoutes } from "./room-reactions.routes.ts";
import { roomReplyRatingRoutes } from "./room-reply-ratings.routes.ts";
import { roomRunRoutes } from "./room-runs.routes.ts";
import { roomToolRoutes } from "./room-tools.routes.ts";
import { fromMentionDto, toMentionDto, toRoomDto, toRoomEventDto, toRoomSummaryDto } from "./rooms.dto.ts";
import {
  archiveRoomProblem,
  assertNever,
  EVENT_ID_CONFLICT,
  NOT_FOUND,
  ROOM_ARCHIVED,
  renameRoomProblem,
  restoreRoomProblem,
  roomWelcomeProblem,
  turnTakingProblem,
} from "./rooms.problems.ts";

/** A member of the workspace knows Rooms exist: 403, as for Members (#10), not 404. */
const OWNERS_ONLY = {
  status: 403,
  code: "forbidden",
  title: "Forbidden",
  detail: "Only workspace Owners see all the Rooms of the workspace.",
} as const;

export const roomRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .route("/:roomId", roomReactionRoutes(deps))
    .route("/:roomId", roomMemoryRoutes(deps))
    .route("/:roomId", roomReplyRatingRoutes(deps))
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
    // #439: the active Rooms, or with ?archived=true the archived ones, the person's Archived list.
    .get("/", validate("query", RoomListQuery), async (c) => {
      const rooms = await listRoomsWithApprovals(deps, c.get("auth"), {
        archived: c.req.valid("query").archived === "true",
      });
      const body: RoomListResponse = {
        // #304: a Room the person is suspended in shows only its name (P5).
        rooms: rooms.map((room) =>
          room.suspended
            ? { id: toPublicId("room", room.id), name: room.name, access: "suspended" as const }
            : {
                ...toRoomSummaryDto(room),
                mentioned: room.mentioned,
                pendingApprovals: room.pendingApprovals,
                agentWorking: room.agentWorking,
                access: "member" as const,
              },
        ),
      };
      return c.json(body, 200);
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
          archived: room.archived,
          isDefault: room.isDefault,
        })),
      };
      return c.json(body, 200);
    })
    // #651: the search of Work. The query is never logged nor counted: it is often a part of a message.
    .get("/search", validate("query", WorkSearchQuery), async (c) => {
      const found = await searchWork(deps, c.get("auth"), { query: c.req.valid("query").q });
      recordWorkSearch(found.rooms.length + found.messages.length > 0);
      const body: WorkSearchResponse = {
        rooms: found.rooms.map((room) => ({
          id: toPublicId("room", room.id),
          name: room.name,
          archived: room.archived,
        })),
        messages: found.messages.map((message) => ({
          roomId: toPublicId("room", message.roomId),
          roomName: message.roomName,
          roomArchived: message.roomArchived,
          seq: message.seq,
          author:
            message.author.type === "user"
              ? { type: "user" as const, id: toPublicId("user", message.author.id), name: message.author.name }
              : { type: "agent" as const, id: toPublicId("agent", message.author.id), name: message.author.name },
          createdAt: message.createdAt.toISOString(),
          snippet: message.snippet,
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
      // ADR-0169: a conversation with an agent reads while its owner talks to the agent, as the Library decides.
      const result = await getRoom(
        { ...deps, conversationTalk: mayTalkToAgent, logger: c.get("logger") },
        c.get("auth"),
        roomId,
      );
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
    // #1328 (ADR-0117): an admin of the Room switches how its agents take a turn uncalled.
    .put("/:roomId/turn-taking", validate("param", RoomParam), validate("json", RoomTurnTakingBody), async (c) => {
      const result = await changeRoomTurnTaking({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        turnTaking: c.req.valid("json").turnTaking,
      });
      if (!result.ok) return problem(c, turnTakingProblem(result.error));
      return c.json(result.value, 200);
    })
    // #1411 (ADR-0171): an admin of a team Room switches whether its lead welcomes new members.
    .put("/:roomId/welcome", validate("param", RoomParam), validate("json", RoomWelcomeBody), async (c) => {
      const result = await changeRoomWelcome({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        welcomeNewMembers: c.req.valid("json").welcomeNewMembers,
      });
      if (!result.ok) return problem(c, roomWelcomeProblem(result.error));
      return c.json(result.value, 200);
    })
    // #439: an active admin, or an Owner, archives the Room; an active admin restores it. Each answers its event.
    .post("/:roomId/archive", validate("param", RoomParam), validate("json", RoomArchiveBody), async (c) => {
      const result = await archiveRoomStoppingRuns({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        ...c.req.valid("json"),
      });
      if (!result.ok) return problem(c, archiveRoomProblem(result.error));
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    })
    .post("/:roomId/restore", validate("param", RoomParam), validate("json", RoomArchiveBody), async (c) => {
      const result = await restoreRoom({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        ...c.req.valid("json"),
      });
      if (!result.ok) return problem(c, restoreRoomProblem(result.error));
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    })
    .post("/:roomId/messages", validate("param", RoomParam), validate("json", PostMessageBody), async (c) => {
      const roomId = fromPublicId("room", c.req.valid("param").roomId) ?? "";
      const { eventId, text, mentions, mentionSpans, openedAtSeq, attachments } = c.req.valid("json");
      // The schema checked each mention's id against its type, and each place against a listed mention.
      const result = await postMessageAndRequestRuns({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId,
        eventId,
        text,
        mentions: mentions.flatMap((mention) => fromMentionDto(mention) ?? []),
        mentionSpans: mentionSpans.flatMap((span) => fromMentionDto(span) ?? []),
        openedAtSeq,
        // The schema checked each prefix: what follows it is the bare id (ADR-0013).
        attachments: attachments?.map((id) => id.slice("file_".length)),
      });
      if (!result.ok) {
        switch (result.error.code) {
          case "room_not_found":
            return problem(c, NOT_FOUND);
          case "agent_assist_unavailable":
            return problem(c, {
              status: 503,
              code: "agent_assist_unavailable",
              title: "Metis unavailable",
              detail: "No model is available for Metis in this workspace. Try again when a model is available.",
            });
          case "rate_limited":
            c.header("Retry-After", String(result.error.retryAfterSeconds));
            return problem(c, {
              status: 429,
              code: "rate_limited",
              title: "Too many messages",
              detail: "Send up to 100 personal messages per minute.",
            });
          // #365: the author reads the Room again, so 409, not 404; the web drops the message instead of sending it.
          case "suspended_since_opened":
            return problem(c, {
              status: 409,
              code: "suspended_since_opened",
              title: "Suspended since the Room was opened",
              detail: "This message was written before you lost access to the Room, so it was not sent.",
            });
          // An Owner reads the Room without being a member (#21): they see it, so 403, not 404.
          case "not_a_member":
            return problem(c, {
              status: 403,
              code: "forbidden",
              title: "Forbidden",
              detail: "Join the Room to write in it.",
            });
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
          // #383: the composer keeps the text and says why (P1 of epic #4).
          case "too_many_agents":
            return problem(c, {
              status: 409,
              code: "too_many_agents",
              title: "Too many agents",
              detail: "Mention up to 3 agents in one message.",
            });
          case "agent_queue_full":
            return problem(c, {
              status: 409,
              code: "agent_queue_full",
              title: "Agent queue full",
              queueLimit: deps.agentRequestCaps.agentMaxQueuedRuns,
              detail: "This agent already has the most requests waiting here. Try again when one finishes.",
              mention: toMentionDto({ type: "agent", id: result.error.agentId }),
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
          case "room_archived":
            return problem(c, ROOM_ARCHIVED);
          // #709: the composer sends the files again before the message.
          case "attachment_not_found":
            return problem(c, {
              status: 409,
              code: "attachment_not_found",
              title: "Attachment not found",
              detail: "A file of this message was not sent to this Room. Attach it again.",
            });
          // ADR-0151: only a Routine's scheduled firing asks for credits before its message; a person's never does.
          case "out_of_credits":
          case "plan_held":
            throw new Error("A person's message was refused for credits");
          default:
            return assertNever(result.error);
        }
      }
      // A retry with an event_id the Room already has created nothing: 200 with the stored event.
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    })
    .get("/:roomId/events", validate("param", RoomParam), validate("query", RoomEventsQuery), async (c) => {
      const roomId = fromPublicId("room", c.req.valid("param").roomId) ?? "";
      const result = await listRoomEvents(
        { ...deps, toolAccountLabels, readableCollections, conversationTalk: mayTalkToAgent, logger: c.get("logger") },
        c.get("auth"),
        { roomId, ...c.req.valid("query") },
      );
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
    .route("/:roomId", roomAttachmentRoutes(deps))
    .route("/:roomId", roomDraftRewriteRoutes(deps))
    .route("/", roomCitationRoutes(deps))
    .route("/", roomCollectionRoutes(deps))
    .route("/", roomMemberRoutes(deps))
    .route("/", roomRunRoutes(deps))
    .route("/", roomCallRoutes(deps))
    .route("/", roomToolRoutes(deps));
