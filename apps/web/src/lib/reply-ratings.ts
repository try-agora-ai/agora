import { AgentReplyRatingsResponse, type RateReplyBody, ReplyRatingsResponse } from "@agora/contracts";
import { z } from "zod";
import type { ApiClient } from "./api.ts";
import { send } from "./room-memory.ts";

// Launch pack: a member's private rating of an agent's reply.

const replies = (client: ApiClient) => client.rooms[":roomId"].replies;

/** The reader's own ratings in the Room. */
export const fetchOwnRatings = (client: ApiClient, roomId: string, signal?: AbortSignal) =>
  send(() => replies(client).ratings.$get({ param: { roomId } }, { init: { signal } }), ReplyRatingsResponse);

const Rated = z.object({ correctionSeq: z.number().int().positive().nullable() });

/** Rates, changes or withdraws (`rating: null`) a reply; `askAgain` is "Redo". */
export const rateReply = (client: ApiClient, roomId: string, seq: number, body: RateReplyBody) =>
  send(() => replies(client)[":seq"].rating.$put({ param: { roomId, seq: String(seq) }, json: body }), Rated);

/** The counts of an agent's ratings; `not_found` for who does not see Usage. */
export const fetchAgentReplyRatings = (client: ApiClient, agentId: string, signal?: AbortSignal) =>
  send(
    () => client.agents[":agentId"]["reply-ratings"].$get({ param: { agentId } }, { init: { signal } }),
    AgentReplyRatingsResponse,
  );
