import { z } from "zod";
import { AgentId, RoomId, ToolId, ToolRequestId, UserId } from "./ids.ts";

// #1405: an agent's request to the Owners for a Tool of the workspace it was not given. The Room's log keeps nothing
// of it (`tool_request.*` are empty); who may see the request reads it here, checked at each read.

const ToolRequestStatus = z.enum(["pending", "accepted", "declined"]);

/** A request as a member of its Room who sees the workspace's Tools reads it, on the card in the Room. */
const RoomToolRequest = z.strictObject({
  id: ToolRequestId,
  /** The `seq` of its `tool_request.created` in the Room's log, where the card sits. */
  seq: z.number().int().positive(),
  agent: z.strictObject({ id: AgentId, name: z.string() }),
  tool: z.strictObject({ id: ToolId, name: z.string() }),
  /** What the agent said it needs the Tool for: Room content, never shown outside the Room. */
  reason: z.string(),
  status: ToolRequestStatus,
  decidedBy: z.strictObject({ id: UserId, name: z.string() }).nullable(),
  createdAt: z.iso.datetime(),
});

/**
 * Response of `GET /tool-requests/room/:roomId`: the requests of the Room the person may see, and whether they decide
 * them (an Owner). Empty for who does not see the workspace's Tools by name.
 */
export const RoomToolRequestsResponse = z.strictObject({
  requests: z.array(RoomToolRequest),
  canDecide: z.boolean(),
});
export type RoomToolRequestsResponse = z.infer<typeof RoomToolRequestsResponse>;

/** Response of `GET /tool-requests`, for Owners in Manage: the pending requests, without the reason, which is the Room's. */
export const PendingToolRequestsResponse = z.strictObject({
  requests: z.array(
    z.strictObject({
      id: ToolRequestId,
      agent: z.strictObject({ id: AgentId, name: z.string() }),
      tool: z.strictObject({ id: ToolId, name: z.string() }),
      room: z.strictObject({ id: RoomId, name: z.string() }),
      createdAt: z.iso.datetime(),
    }),
  ),
});
export type PendingToolRequestsResponse = z.infer<typeof PendingToolRequestsResponse>;

export const ToolRequestParam = z.strictObject({ toolRequestId: ToolRequestId });

/** Body of `POST /tool-requests/:toolRequestId/decision`: an Owner gives the agent the Tool, or declines. */
export const ToolRequestDecisionBody = z.strictObject({ decision: z.enum(["accept", "decline"]) });
export type ToolRequestDecisionBody = z.infer<typeof ToolRequestDecisionBody>;

/** Response of the decision: the request's state after it. */
export const ToolRequestDecisionResponse = z.strictObject({ status: z.enum(["accepted", "declined"]) });
export type ToolRequestDecisionResponse = z.infer<typeof ToolRequestDecisionResponse>;
