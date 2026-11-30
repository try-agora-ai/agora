import { expect, it } from "vitest";
import {
  ConversationListQuery,
  ConversationListResponse,
  ConversationParam,
  ConversationResponse,
  CreateConversationBody,
  RenameConversationBody,
} from "./conversations.ts";

// ADR-0086: the shapes of the conversations of the personal chat, between the web and the API.

const room = "room_0199e5c2-7f3a-7b4c-8d5e-000000000001";

const messagesOf = (result: { success: boolean; error?: { issues: Array<{ message: string }> } }) =>
  result.error?.issues.map((issue) => issue.message) ?? [];

// fails if: a title is not trimmed, an empty or too long one passes, or a conversation cannot start without a title
it("a title is trimmed, required when renaming, at most 80 characters, and optional when creating", () => {
  expect(CreateConversationBody.parse({})).toEqual({});
  expect(CreateConversationBody.parse({ title: "  Launch  " })).toEqual({ title: "Launch" });
  expect(RenameConversationBody.parse({ title: "x".repeat(80) }).title).toHaveLength(80);
  expect(messagesOf(RenameConversationBody.safeParse({ title: "   " }))).toEqual([
    "Enter a title for the conversation.",
  ]);
  expect(messagesOf(RenameConversationBody.safeParse({ title: "x".repeat(81) }))).toEqual([
    "Use at most 80 characters for the title.",
  ]);
  expect(RenameConversationBody.safeParse({}).success).toBe(false);
  expect(CreateConversationBody.safeParse({ title: "Launch", members: [] }).success).toBe(false);
});

// fails if: the page is not 30 by default, goes above 50 or below 1, or takes a cursor that is not a Room's id
it("a page brings 30 conversations by default, from 1 to 50, before a Room's id", () => {
  expect(ConversationListQuery.parse({})).toEqual({ limit: 30 });
  expect(ConversationListQuery.parse({ limit: "50", before: room })).toEqual({ limit: 50, before: room });
  expect(ConversationListQuery.safeParse({ limit: "51" }).success).toBe(false);
  expect(ConversationListQuery.safeParse({ limit: "0" }).success).toBe(false);
  expect(ConversationListQuery.safeParse({ before: "agent_0199e5c2-7f3a-7b4c-8d5e-000000000001" }).success).toBe(false);
});

// fails if: the list answers without the title's null, or `next` becomes required on the last page
it("the list takes untitled conversations and no next page", () => {
  const conversation = { id: room, title: null, createdAt: "2026-03-01T10:00:00.000Z", agentId: null };
  expect(ConversationListResponse.parse({ conversations: [conversation] })).toEqual({ conversations: [conversation] });
});

// fails if: the route takes an id that is not a Room's, or the opened conversation answers without a whole `lastSeq`
it("a conversation is addressed by a Room's id and opens with its last seq", () => {
  expect(ConversationParam.parse({ conversationId: room })).toEqual({ conversationId: room });
  expect(ConversationParam.safeParse({}).success).toBe(false);
  expect(ConversationParam.safeParse({ conversationId: "agent_0199e5c2-7f3a-7b4c-8d5e-000000000001" }).success).toBe(
    false,
  );
  const opened = { id: room, title: "Launch", createdAt: "2026-03-01T10:00:00.000Z", agentId: null };
  expect(ConversationResponse.parse({ ...opened, lastSeq: 0 })).toEqual({ ...opened, lastSeq: 0 });
  expect(ConversationResponse.safeParse(opened).success).toBe(false);
  expect(ConversationResponse.safeParse({ ...opened, lastSeq: -1 }).success).toBe(false);
  expect(ConversationResponse.safeParse({ ...opened, lastSeq: 1.5 }).success).toBe(false);
});

// fails if: a conversation cannot be started with an agent's id, or takes the id of something else (ADR-0169)
it("a conversation starts with an agent by its agent_ id", () => {
  const agentId = "agent_0199e5c2-7f3a-7b4c-8d5e-000000000002";
  expect(CreateConversationBody.parse({ agentId })).toEqual({ agentId });
  expect(CreateConversationBody.safeParse({ agentId: room }).success).toBe(false);
});
