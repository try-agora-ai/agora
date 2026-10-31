import { expect, it } from "vitest";
import { agentPath, routeOf } from "./route.ts";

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
