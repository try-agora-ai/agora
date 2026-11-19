import { RoomResponse } from "@agora/contracts";
import { expect, it } from "vitest";
import { ROOM_A, USER } from "@/testing/web-fixtures.ts";
import { mayBeConversation } from "./personal-conversation.ts";

const personal = RoomResponse.parse({
  ...ROOM_A,
  members: [{ userId: USER.id, name: USER.name, role: "member" }],
});

// fails if: the owner alone, without Room actions or agents, is never checked at the personal conversation address
it("a plain member alone can be a personal conversation", () => {
  expect(mayBeConversation(personal, USER.id)).toBe(true);
});

// fails if: a shared Room's people, agents, permissions or archived state are mistaken for a private conversation
it.each<[string, Partial<RoomResponse>]>([
  ["no member", { members: [] }],
  [
    "two members",
    {
      members: [
        { userId: USER.id, name: USER.name, photoVersion: null, role: "member", status: "active" },
        {
          userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9",
          name: "Bea",
          photoVersion: null,
          role: "member",
          status: "active",
        },
      ],
    },
  ],
  [
    "a different person alone",
    {
      members: [
        {
          userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9",
          name: "Bea",
          photoVersion: null,
          role: "member",
          status: "active",
        },
      ],
    },
  ],
  [
    "an admin",
    { members: [{ userId: USER.id, name: USER.name, photoVersion: null, role: "admin", status: "active" }] },
  ],
  ["an agent", { agents: [{ agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1", name: "Atlas", archived: false }] }],
  ["a right to rename", { canRename: true }],
  ["a right to manage members", { canManageMembers: true }],
  ["an archive", { archived: true }],
])("a Room with %s is not a personal conversation candidate", (_name, room) => {
  expect(mayBeConversation({ ...personal, ...room }, USER.id)).toBe(false);
});
