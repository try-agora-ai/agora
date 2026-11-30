import { AgentName } from "@agora/contracts";
import { describe, expect, it } from "vitest";
import { TEAM_TEMPLATES } from "./team-templates.ts";

const withAgents = TEAM_TEMPLATES.filter((template) => template.agents.length > 0);

// fails if: an area is missing, out of order, or "Start from scratch" is not last
it("offers the six areas and Start from scratch, in that order", () => {
  expect(TEAM_TEMPLATES.map((template) => template.id)).toEqual([
    "support",
    "sales",
    "marketing",
    "operations",
    "product",
    "engineering",
    "scratch",
  ]);
  expect(withAgents.map((template) => template.roomName)).toEqual([
    "Support",
    "Sales",
    "Marketing",
    "Operations",
    "Product",
    "Engineering",
  ]);
});

describe.each(withAgents.map((template) => [template.id, template] as const))("the %s template", (_, template) => {
  // fails if: a team is a single agent or a crowd, or an agent has a name people cannot mention
  it("has two or three agents with names an agent may have", () => {
    expect([2, 3]).toContain(template.agents.length);
    for (const agent of template.agents) {
      expect(AgentName.safeParse(agent.name).success).toBe(true);
      expect(agent.name).toMatch(/^\S+$/);
      expect(agent.description.length).toBeLessThanOrEqual(160);
    }
  });

  // fails if: a template has no suggested Tools, or not exactly three first tasks for agents of its own
  it("suggests Tools by name and three first tasks, each for one of its agents", () => {
    expect(template.suggestedTools.length).toBeGreaterThan(0);
    expect(template.firstTasks).toHaveLength(3);
    const keys = template.agents.map((agent) => agent.key);
    for (const task of template.firstTasks) expect(keys).toContain(task.agentKey);
  });
});

// fails if: two templates share an agent's name or key, so applying both would give one a suffixed name
it("no two template agents share a name or a template identity", () => {
  const agents = withAgents.flatMap((template) => template.agents.map((agent) => ({ template, agent })));
  const names = agents.map(({ agent }) => agent.name.toLowerCase());
  const identities = agents.map(({ template, agent }) => `${template.id}.${agent.key}`);
  expect(new Set(names).size).toBe(15);
  expect(new Set(identities).size).toBe(15);
});

// fails if: "Start from scratch" writes a Room, suggests Tools or proposes tasks
it("Start from scratch has no agents, Room, Tools nor tasks", () => {
  const scratch = TEAM_TEMPLATES.find((template) => template.id === "scratch");
  expect(scratch).toMatchObject({ agents: [], roomName: null, suggestedTools: [], firstTasks: [] });
});
