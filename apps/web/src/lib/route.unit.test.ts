import { expect, it } from "vitest";
import {
  agentPath,
  conversationPath,
  editSkillPath,
  managePageOf,
  NEW_AGENT_FROM_SCRATCH_PATH,
  NEW_SKILL_FROM_SCRATCH_PATH,
  NEW_SKILL_PATH,
  newCollectionFromPath,
  pagePathOf,
  routeOf,
} from "./route.ts";

// #429: an agent's page has an address of its own, beside its editor's.

// fails if: an agent's address is not its page, or an address that only contains one, or goes on past it, is
it.each([
  ["/library/agents/agent_1", { kind: "agent", agentId: "agent_1" }],
  ["/library/agents/agent_1/", { kind: "agent", agentId: "agent_1" }],
  ["/library/agents/agent_1/edit", { kind: "edit-agent", agentId: "agent_1" }],
  ["/library/agents/new", { kind: "new-agent" }],
  ["/library/agents/agent_1/history", { kind: "home" }],
  ["/shared/library/agents/agent_1", { kind: "home" }],
])("%s is %j", (path, route) => {
  expect(routeOf(path)).toEqual(route);
});

// fails if: an escaped id is not read back as it was written, or one that cannot be decoded is lost
it("the id in an agent's address is decoded, and kept as written when it cannot be", () => {
  expect(routeOf(agentPath("agent 1"))).toEqual({ kind: "agent", agentId: "agent 1" });
  expect(routeOf("/library/agents/agent%E0%A4%A")).toEqual({ kind: "agent", agentId: "agent%E0%A4%A" });
});

// #763: New agent ▾ opens the editor With Metis, as before, or From scratch, at an address of its own.

// fails if: From scratch is read as With Metis, as an agent named "new", or an address past it as either
it.each([
  ["/library/agents/new", { kind: "new-agent" }],
  ["/library/agents/new/", { kind: "new-agent" }],
  ["/library/agents/new/scratch", { kind: "new-agent-from-scratch" }],
  ["/library/agents/new/scratch/", { kind: "new-agent-from-scratch" }],
  ["/library/agents/new/scratch/more", { kind: "home" }],
  ["/shared/library/agents/new/scratch", { kind: "home" }],
])("%s is %j", (path, route) => {
  expect(routeOf(path)).toEqual(route);
});

// fails if: the address of From scratch is not the one read back as it
it("the address of From scratch is read back as it", () => {
  expect(NEW_AGENT_FROM_SCRATCH_PATH).toBe("/library/agents/new/scratch");
});

// #739: New collection opened from a Connection, with what it syncs already picked.

// fails if: New collection from a Connection is read as a Collection named "new", or loses the Connection
it.each([
  ["/library/collections/new", { kind: "new-collection", fromConnectionId: null }],
  ["/library/collections/new/from/connection_1", { kind: "new-collection", fromConnectionId: "connection_1" }],
  ["/library/collections/new/from/connection_1/", { kind: "new-collection", fromConnectionId: "connection_1" }],
  ["/library/collections/new/from/", { kind: "home" }],
  ["/shared/library/collections/new/from/connection_1", { kind: "home" }],
  ["/library/collections/new/from/connection_1/edit", { kind: "home" }],
])("%s is %j", (path, route) => {
  expect(routeOf(path)).toEqual(route);
});

// fails if: the address of New collection from a Connection does not lead back to that Connection
it("the address of New collection from a Connection is read back with the Connection", () => {
  expect(newCollectionFromPath("connection 1")).toBe("/library/collections/new/from/connection%201");
  expect(routeOf(newCollectionFromPath("connection 1"))).toEqual({
    kind: "new-collection",
    fromConnectionId: "connection 1",
  });
});

// #777: the editor of a Skill has addresses of its own, as the agent's (#741).

// fails if: New skill is read as a Skill named "new", a Skill's editor as its page, or an address past it as either
it.each([
  ["/library/skills/new", { kind: "new-skill" }],
  ["/library/skills/new/", { kind: "new-skill" }],
  // #764: Create skill ▾ From scratch, beside With Metis at New skill's address.
  ["/library/skills/new/scratch", { kind: "new-skill-from-scratch" }],
  ["/library/skills/new/scratch/", { kind: "new-skill-from-scratch" }],
  ["/library/skills/new/scratch/more", { kind: "home" }],
  ["/library/skills/skill_1/edit", { kind: "edit-skill", skillId: "skill_1" }],
  ["/library/skills/skill_1/edit/", { kind: "edit-skill", skillId: "skill_1" }],
  ["/library/skills/skill_1", { kind: "skill", skillId: "skill_1" }],
  ["/library/skills/skill_1/edit/more", { kind: "home" }],
  ["/shared/library/skills/skill_1/edit", { kind: "home" }],
])("%s is %j", (path, route) => {
  expect(routeOf(path)).toEqual(route);
});

// fails if: the address of a Skill's editor does not lead back to that Skill, escaped as written
it("the addresses of the Skill's editor are read back", () => {
  expect(NEW_SKILL_PATH).toBe("/library/skills/new");
  expect(NEW_SKILL_FROM_SCRATCH_PATH).toBe("/library/skills/new/scratch");
  expect(editSkillPath("skill 1")).toBe("/library/skills/skill%201/edit");
  expect(routeOf(editSkillPath("skill 1"))).toEqual({ kind: "edit-skill", skillId: "skill 1" });
  expect(routeOf("/library/skills/skill%E0%A4%A/edit")).toEqual({ kind: "edit-skill", skillId: "skill%E0%A4%A" });
});

// fails if: opening an editor over a page counts as a move to another page, which takes the focus to that page's
// title instead of the editor's, or a move between pages does not count (#475)
it.each([
  ["/library/agents/new", "/library/agents"],
  ["/library/agents/new/scratch", "/library/agents"],
  ["/library/agents/agent_1/edit", "/library/agents"],
  ["/library/skills/new", "/library/skills"],
  ["/library/skills/new/scratch", "/library/skills"],
  ["/library/skills/skill%201/edit", "/library/skills/skill%201"],
  ["/library/skills/skill_1", "/library/skills/skill_1"],
  ["/library/agents/agent_1", "/library/agents/agent_1"],
  ["/rooms/room_1", "/rooms/room_1"],
])("the page under %s is %s", (path, page) => {
  expect(pagePathOf(path)).toBe(page);
});

// fails if: the home of the personal chat or a conversation reads as Work's home, as a Room or as nothing
it.each([
  ["/conversations", { kind: "new-conversation" }],
  ["/conversations/", { kind: "new-conversation" }],
  ["/conversations/new/skill", { kind: "new-conversation", asking: "Help me create a new skill" }],
  ["/conversations/room_1", { kind: "conversation", conversationId: "room_1" }],
  ["/conversations/room%5F1/", { kind: "conversation", conversationId: "room_1" }],
  ["/conversations/%E0%A4%A", { kind: "conversation-not-found" }],
  ["/rooms/room_1", { kind: "room", roomId: "room_1" }],
  // Only that address: not one that contains it, nor goes on past it.
  ["/shared/conversations/room_1", { kind: "home" }],
  ["/conversations/room_1/more", { kind: "home" }],
])("%s is %j", (path, route) => {
  expect(routeOf(path)).toEqual(route);
});

it("a conversation's address reads back as the conversation", () => {
  expect(conversationPath("room_1")).toBe("/conversations/room_1");
  expect(routeOf(conversationPath("room_1"))).toEqual({ kind: "conversation", conversationId: "room_1" });
});

// fails if: Governance has no address under Manage, or an address past it is read as Governance (#948)
it.each([
  ["/manage/governance", { page: "governance" }],
  ["/manage/governance/", { page: "governance" }],
  ["/manage/governance/agents", { page: "members" }],
])("Manage at %s is %j", (path, page) => {
  expect(managePageOf(path)).toEqual(page);
});

// fails if: Security has no address under Manage, or an address past it is read as Security (#997)
it.each([
  ["/manage/security", { page: "security" }],
  ["/manage/security/", { page: "security" }],
  ["/manage/security/domains", { page: "members" }],
])("Manage at %s is %j", (path, page) => {
  expect(managePageOf(path)).toEqual(page);
});

// fails if: Models has no address under Manage, or an address past it is read as Models (#950)
it.each([
  ["/manage/models", { page: "models" }],
  ["/manage/models/", { page: "models" }],
  ["/manage/models/openai", { page: "members" }],
])("Manage at %s is %j", (path, page) => {
  expect(managePageOf(path)).toEqual(page);
});
