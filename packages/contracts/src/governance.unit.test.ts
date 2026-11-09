import { expect, it } from "vitest";
import { GovernanceBody, GovernanceResponse } from "./governance.ts";

const GROUP = "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const everyone = { rule: "everyone", groupIds: [] };

// fails if: Governance accepts a rule nobody decided, a field it does not know, or groups that do not match the rule
it.each([
  { body: { agentCreation: everyone, skillCreation: everyone }, ok: true },
  { body: { agentCreation: { rule: "owners", groupIds: [] }, skillCreation: everyone }, ok: true },
  { body: { agentCreation: { rule: "groups", groupIds: [GROUP] }, skillCreation: everyone }, ok: true },
  { body: { agentCreation: everyone, skillCreation: { rule: "groups", groupIds: [GROUP] } }, ok: true },
  { body: { agentCreation: { rule: "groups", groupIds: [] }, skillCreation: everyone }, ok: false },
  { body: { agentCreation: everyone, skillCreation: { rule: "groups", groupIds: [] } }, ok: false },
  { body: { agentCreation: { rule: "owners", groupIds: [GROUP] }, skillCreation: everyone }, ok: false },
  { body: { agentCreation: { rule: "groups", groupIds: ["room_1"] }, skillCreation: everyone }, ok: false },
  { body: { agentCreation: { rule: "admins", groupIds: [] }, skillCreation: everyone }, ok: false },
  { body: { agentCreation: everyone }, ok: true },
  { body: { skillCreation: { rule: "groups", groupIds: [GROUP] } }, ok: true },
  { body: {}, ok: false },
  { body: { agentCreation: everyone, skillCreation: everyone, extra: true }, ok: false },
])("Governance body $body: $ok", ({ body, ok }) => {
  expect(GovernanceBody.safeParse(body).success).toBe(ok);
});

// fails if: more groups than the limit are accepted for one option
it("an option names at most 100 groups", () => {
  const groupIds = (count: number) =>
    Array.from(
      { length: count },
      (_, index) => `group_0199e5c2-7f3a-7b4c-8d5e-6f7081${String(index).padStart(6, "0")}`,
    );
  const body = (count: number) => ({
    agentCreation: { rule: "groups", groupIds: groupIds(count) },
    skillCreation: everyone,
  });

  expect(GovernanceBody.safeParse(body(100)).success).toBe(true);
  expect(GovernanceBody.safeParse(body(101)).success).toBe(false);
});

// fails if: the response leaves out the groups' names, or accepts a rule nobody decided
it.each([
  {
    response: {
      agentCreation: { rule: "groups", groups: [{ id: GROUP, name: "Builders" }] },
      skillCreation: { rule: "owners", groups: [] },
    },
    ok: true,
  },
  {
    response: {
      agentCreation: { rule: "groups", groups: [{ id: GROUP }] },
      skillCreation: { rule: "owners", groups: [] },
    },
    ok: false,
  },
  {
    response: { agentCreation: { rule: "admins", groups: [] }, skillCreation: { rule: "owners", groups: [] } },
    ok: false,
  },
])("Governance response $response: $ok", ({ response, ok }) => {
  expect(GovernanceResponse.safeParse(response).success).toBe(ok);
});
