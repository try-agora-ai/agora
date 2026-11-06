import {
  ChangeReactionBody,
  fromPublicId,
  ReactionsQuery,
  type ReactionsResponse,
  RoomParam,
  toPublicId,
} from "@agora/contracts";
import { changeReaction, type Deps, listReactions } from "@agora/domain";
import { Hono } from "hono";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { toRoomEventDto } from "./rooms.dto.ts";
import { assertNever, EVENT_ID_CONFLICT, NOT_FOUND, ROOM_ARCHIVED } from "./rooms.problems.ts";

export const roomReactionRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    .post("/:roomId/reactions", validate("param", RoomParam), validate("json", ChangeReactionBody), async (c) => {
      const result = await changeReaction({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        ...c.req.valid("json"),
      });
      if (!result.ok) {
        switch (result.error.code) {
          case "room_not_found":
            return problem(c, NOT_FOUND);
          case "not_a_member":
            return problem(c, {
              status: 403,
              code: "forbidden",
              title: "Forbidden",
              detail: "Only active members can react.",
            });
          case "room_archived":
            return problem(c, ROOM_ARCHIVED);
          case "event_id_conflict":
            return problem(c, EVENT_ID_CONFLICT);
          case "invalid_reaction":
            return problem(c, { status: 400, code: "validation_failed", title: "Invalid reaction" });
          default:
            return assertNever(result.error);
        }
      }
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    })
    .get("/:roomId/reactions", validate("param", RoomParam), validate("query", ReactionsQuery), async (c) => {
      const result = await listReactions({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        ...c.req.valid("query"),
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      const response: ReactionsResponse = {
        lastSeq: result.value.lastSeq,
        reactions: result.value.reactions.map((row) => ({
          messageSeq: row.messageSeq,
          userId: toPublicId("user", row.userId),
          emoji: row.emoji,
        })),
      };
      return c.json(response);
    });
