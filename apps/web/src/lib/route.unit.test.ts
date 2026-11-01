import { expect, it } from "vitest";
import { agentPath, newCollectionFromPath, routeOf } from "./route.ts";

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
