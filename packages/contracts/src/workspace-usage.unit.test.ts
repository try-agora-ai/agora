import { expect, it } from "vitest";
import { WorkspaceUsageQuery, WorkspaceUsageResponse } from "./index.ts";

// #949: Manage → Usage, the query and the answer of `GET /usage`.

const MONTH = { from: "2026-10-01T03:00:00.000Z", to: "2026-11-01T03:00:00.000Z", timeZone: "America/Sao_Paulo" };
const sum = { count: 2, costMicroUsd: 150_000 };
const USAGE = {
  total: sum,
  agents: [{ agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", agentName: "Atlas", ...sum }],
  people: [{ userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bea", ...sum }],
  days: [{ day: "2026-10-01", ...sum }],
};

// fails if: a period or a time zone is dropped, an unknown time zone passes or says another thing, or a field outside
// the query passes
it("the query takes a period and a time zone the runtime knows, and nothing else", () => {
  expect(WorkspaceUsageQuery.parse(MONTH)).toEqual(MONTH);
  expect(WorkspaceUsageQuery.safeParse({ ...MONTH, limit: "5" }).success).toBe(false);
  expect(WorkspaceUsageQuery.safeParse({ ...MONTH, from: "October" }).success).toBe(false);
  const unknown = WorkspaceUsageQuery.safeParse({ ...MONTH, timeZone: "Mars/Olympus" });
  expect(unknown.success ? [] : unknown.error.issues.map((issue) => [issue.path, issue.message])).toEqual([
    [["timeZone"], "Expected an IANA time zone"],
  ]);
});

// fails if: a part of the answer loses a field, takes one more, or takes a negative sum or a day that is not a date
it("the answer keeps every sum, agent, person and day, and nothing else", () => {
  expect(WorkspaceUsageResponse.parse(USAGE)).toEqual(USAGE);
  const refused = (change: object) => WorkspaceUsageResponse.safeParse({ ...USAGE, ...change }).success;
  expect(refused({ extra: true })).toBe(false);
  expect(refused({ total: { ...sum, extra: true } })).toBe(false);
  expect(refused({ total: { ...sum, count: -1 } })).toBe(false);
  expect(refused({ agents: [{ ...USAGE.agents[0], message: "hi" }] })).toBe(false);
  expect(refused({ people: [{ ...USAGE.people[0], message: "hi" }] })).toBe(false);
  expect(refused({ days: [{ ...USAGE.days[0], day: "October 1st" }] })).toBe(false);
});
