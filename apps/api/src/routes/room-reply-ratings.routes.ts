import { fromPublicId, RateReplyBody, ReplyRatingParam, type ReplyRatingsResponse, RoomParam } from "@agora/contracts";
import { type Deps, listOwnRatings, rateReply } from "@agora/domain";
import { Hono } from "hono";
import { z } from "zod";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { assertNever, NOT_FOUND } from "./rooms.problems.ts";

const bareRoom = (roomId: string) => z.string().parse(fromPublicId("room", roomId));

type RateError = Extract<Awaited<ReturnType<typeof rateReply>>, { ok: false }>["error"];

function rateProblem(error: RateError) {
  switch (error.code) {
    case "room_not_found":
      return NOT_FOUND;
    case "not_a_member":
      return {
        status: 403,
        code: "forbidden",
        title: "Forbidden",
        detail: "Only active members of the Room rate replies.",
      } as const;
    case "ask_again_refused":
      // The rating is kept; only the message of "Redo" was refused, for the reason a message would be.
      return {
        status: 409,
        code: "ask_again_refused",
        title: "Could not ask again",
        detail: "Your rating was saved, but the request to the agent could not be sent.",
      } as const;
    default:
      return assertNever(error);
  }
}

/** Launch pack: a member's private rating of an agent's reply, and the correction a thumbs down carries. */
export const roomReplyRatingRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    .get("/replies/ratings", validate("param", RoomParam), async (c) => {
      const result = await listOwnRatings({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: bareRoom(c.req.valid("param").roomId),
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      const body: ReplyRatingsResponse = {
        ratings: result.value.map((rating) => ({
          messageSeq: rating.messageSeq,
          rating: rating.rating,
          reason: rating.reason,
          note: rating.note,
          correctionSeq: rating.correctionSeq,
        })),
      };
      return c.json(body);
    })
    .put("/replies/:seq/rating", validate("param", ReplyRatingParam), validate("json", RateReplyBody), async (c) => {
      const { roomId, seq } = c.req.valid("param");
      const result = await rateReply({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: bareRoom(roomId),
        messageSeq: seq,
        ...c.req.valid("json"),
      });
      if (!result.ok) return problem(c, rateProblem(result.error));
      return c.json(result.value);
    });
