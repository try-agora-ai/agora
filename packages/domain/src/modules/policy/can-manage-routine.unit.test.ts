import { describe, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canCreateRoutine, canEditRoutine, canManageRoutine } from "./can-manage-routine.ts";

const as = (userId: string, role: AuthContext["role"]): AuthContext => ({ userId, workspaceId: "w", role });
const routine = { createdBy: "ada" };

describe("canManageRoutine", () => {
  // fails if: someone other than the creator or an Owner sees or pauses a Routine, or one of them cannot
  it.each([
    ["the creator, a member", as("ada", "member"), true],
    ["an Owner who did not create it", as("bob", "owner"), true],
    ["a Manager who did not create it", as("bob", "manager"), false],
    ["a member who did not create it", as("bob", "member"), false],
  ])("%s → %s", (_, actor, expected) => {
    expect(canManageRoutine(actor, routine)).toBe(expected);
  });
});

describe("canEditRoutine", () => {
  // fails if: anyone but the creator changes what is sent in the creator's name
  it.each([
    ["the creator", as("ada", "member"), true],
    ["an Owner who did not create it", as("bob", "owner"), false],
  ])("%s → %s", (_, actor, expected) => {
    expect(canEditRoutine(actor, routine)).toBe(expected);
  });
});

describe("canCreateRoutine", () => {
  const active = { membership: { role: "member" as const, status: "active" as const } };
  const open = { archived: false, kind: "room" as const, agentAvailable: true };
  // fails if: a Routine can be created by someone who could not mention the agent in the Room themselves
  it.each([
    ["an active member, agent available", { ...active, ...open }, true],
    ["an Owner who only reads the Room", { membership: null, ...open }, false],
    ["a suspended member", { membership: { role: "member" as const, status: "suspended" as const }, ...open }, false],
    ["an archived Room", { ...active, ...open, archived: true }, false],
    ["a personal conversation", { ...active, ...open, kind: "personal" as const }, false],
    ["the agent not available", { ...active, ...open, agentAvailable: false }, false],
  ])("%s → %s", (_, facts, expected) => {
    expect(canCreateRoutine(as("ada", "member"), facts)).toBe(expected);
  });
});
