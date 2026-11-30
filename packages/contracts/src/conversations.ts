import { z } from "zod";
import { AgentId, RoomId } from "./ids.ts";

// ADR-0086: the conversations of the personal chat. A conversation is kept as a Room of kind `personal`, so its id is
// a Room's: its messages, its log and its live stream go through the Room's routes, for its owner only.

const ConversationTitle = z
  .string()
  .trim()
  .min(1, { error: "Enter a title for the conversation." })
  .max(80, { error: "Use at most 80 characters for the title." });

/**
 * Body of `POST /conversations`: the title is optional; a conversation starts without one. ADR-0169: with `agentId`,
 * the conversation is with that agent of the catalog, who answers it in place of Metis.
 */
export const CreateConversationBody = z.strictObject({
  title: ConversationTitle.optional(),
  agentId: AgentId.optional(),
});
export type CreateConversationBody = z.infer<typeof CreateConversationBody>;

/** Body of `PATCH /conversations/:conversationId`: its owner gives it a title. */
export const RenameConversationBody = z.strictObject({ title: ConversationTitle });
export type RenameConversationBody = z.infer<typeof RenameConversationBody>;

export const ConversationParam = z.strictObject({ conversationId: RoomId });

/** Query of `GET /conversations`: a page of the person's conversations, those before the cursor `before`. */
export const ConversationListQuery = z.strictObject({
  before: RoomId.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});

/** A conversation as its owner sees it; `title` is `null` until they give one. */
export const ConversationSummary = z.strictObject({
  id: RoomId,
  title: z.string().nullable(),
  createdAt: z.iso.datetime(),
  /** ADR-0169: the agent the conversation is with; `null` with Metis. */
  agentId: AgentId.nullable().default(null),
});
export type ConversationSummary = z.infer<typeof ConversationSummary>;

/** Response of `GET /conversations`: the most recent first; `next` is the cursor of the next page, absent at the end. */
export const ConversationListResponse = z.strictObject({
  conversations: z.array(ConversationSummary),
  next: RoomId.optional(),
});
export type ConversationListResponse = z.infer<typeof ConversationListResponse>;

/** Response of `GET /conversations/:conversationId`: with `lastSeq`, to read its events after it. */
export const ConversationResponse = ConversationSummary.extend({ lastSeq: z.number().int().min(0) });
export type ConversationResponse = z.infer<typeof ConversationResponse>;

/** ADR-0169: response of `GET /conversations/agents`: the agents the person talks to in a conversation, by name. */
export const TalkableAgentsResponse = z.strictObject({
  agents: z.array(z.strictObject({ id: AgentId, name: z.string() })),
});
export type TalkableAgentsResponse = z.infer<typeof TalkableAgentsResponse>;
