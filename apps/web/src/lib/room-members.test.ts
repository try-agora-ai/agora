import type { RoomEvent } from "@agora/contracts";
import { expect, it } from "vitest";
import { agentsAfter } from "./room-members.ts";

const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const NOVA = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const ADA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";

const agentEvent = (seq: number, type: "agent.added" | "agent.removed", agentId: string, name: string): RoomEvent => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
  type,
  author: { type: "user", id: ADA },
  payload: { agentId, name },
  createdAt: "2026-10-16T00:00:00.000Z",
});

// fails if: an event older than the opening puts back the agent as it was then, over what the Room says now
it("an agent added, removed and added again keeps the name and the archive of the opening", () => {
  // Atlas was renamed to Atlas Prime and archived in Library after the last add; the Room is opened afterwards.
  const opened = [{ agentId: ATLAS, name: "Atlas Prime", archived: true }];
  const log = [
    agentEvent(1, "agent.added", ATLAS, "Atlas"),
    agentEvent(2, "agent.removed", ATLAS, "Atlas"),
    agentEvent(3, "agent.added", ATLAS, "Atlas"),
  ];

  expect(agentsAfter(opened, log)).toEqual([{ agentId: ATLAS, name: "Atlas Prime", archived: true }]);
});

// fails if: a removal or an add that happened after the opening does not change the list
it("an agent added or removed after the opening joins or leaves the list", () => {
  const opened = [{ agentId: ATLAS, name: "Atlas", archived: false }];
  const log = [agentEvent(4, "agent.removed", ATLAS, "Atlas"), agentEvent(5, "agent.added", NOVA, "Nova")];

  expect(agentsAfter(opened, log)).toEqual([{ agentId: NOVA, name: "Nova", archived: false }]);
});
