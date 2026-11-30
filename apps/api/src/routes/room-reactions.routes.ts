import {
  ChangeReactionBody,
  fromPublicId,
  ReactionsQuery,
  type ReactionsResponse,
  RoomParam,
  toPublicId,
} from "@agora/contracts";
import { changeReaction, type Deps, listReactions, mayTalkToAgent } from "@agora/domain";
import { Hono } from "hono";
import { z } from "zod";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { reactionProblem } from "./room-reactions.problems.ts";
import { toRoomEventDto } from "./rooms.dto.ts";
import { NOT_FOUND } from "./rooms.problems.ts";

export const roomReactionRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    .post("/reactions", validate("param", RoomParam), validate("json", ChangeReactionBody), async (c) => {
      const result = await changeReaction(
        { ...deps, conversationTalk: mayTalkToAgent, logger: c.get("logger") },
        c.get("auth"),
        {
          roomId: z.string().parse(fromPublicId("room", c.req.valid("param").roomId)),
          ...c.req.valid("json"),
        },
      );
      if (!result.ok) return problem(c, reactionProblem(result.error));
      return c.json(toRoomEventDto(result.value.event), result.value.resent ? 200 : 201);
    })
    .get("/reactions", validate("param", RoomParam), validate("query", ReactionsQuery), async (c) => {
      const result = await listReactions(
        { ...deps, conversationTalk: mayTalkToAgent, logger: c.get("logger") },
        c.get("auth"),
        {
          roomId: z.string().parse(fromPublicId("room", c.req.valid("param").roomId)),
          ...c.req.valid("query"),
        },
      );
      if (!result.ok) return problem(c, NOT_FOUND);
      const response: ReactionsResponse = {
        lastSeq: result.value.lastSeq,
        reactions: result.value.reactions.map((row) =>
          "userId" in row
            ? { messageSeq: row.messageSeq, userId: toPublicId("user", row.userId), emoji: row.emoji }
            : { messageSeq: row.messageSeq, agentId: toPublicId("agent", row.agentId), emoji: row.emoji },
        ),
      };
      return c.json(response);
    });
