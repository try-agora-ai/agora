import { describe, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import {
  canConfirmMemory,
  canEraseMemory,
  canManageRoomMemory,
  canRecallMyRoomMemory,
  canRetractMemory,
  canSeeRoomMemory,
} from "./can-change-room-memory.ts";

const actor: AuthContext = { userId: "person", workspaceId: "workspace", role: "member" };
const member = { role: "member", status: "active" } as const;
const admin = { role: "admin", status: "active" } as const;
const suspended = { role: "member", status: "suspended" } as const;

describe("canSeeRoomMemory", () => {
  // fails if: the memory has another audience than the Room's (ADR-0110)
  it.each([
    { membership: member, workspaceRole: null, expected: true },
    { membership: null, workspaceRole: "owner", expected: true },
    { membership: null, workspaceRole: "member", expected: false },
    { membership: suspended, workspaceRole: null, expected: false },
  ] as const)("$membership, workspace $workspaceRole: $expected", ({ membership, workspaceRole, expected }) => {
    expect(canSeeRoomMemory(actor, { membership, workspaceRole, kind: "room" as const })).toBe(expected);
  });

  // fails if: a personal conversation, whose owner is its active member, shows a Room memory (ADR-0110)
  it("the owner of a personal conversation sees no Room memory in it", () => {
    expect(canSeeRoomMemory(actor, { membership: member, workspaceRole: null, kind: "personal" as const })).toBe(false);
  });
});

describe.each([
  ["canConfirmMemory", canConfirmMemory],
  ["canRetractMemory", canRetractMemory],
] as const)("%s", (_name, can) => {
  // fails if: someone outside the Room, a suspended member, an archived Room or a Room with memory off changes it (D3, D6)
  it.each([
    { membership: member, archived: false, memoryEnabled: true, expected: true },
    { membership: admin, archived: false, memoryEnabled: true, expected: true },
    { membership: null, archived: false, memoryEnabled: true, expected: false },
    { membership: suspended, archived: false, memoryEnabled: true, expected: false },
    { membership: member, archived: true, memoryEnabled: true, expected: false },
    { membership: member, archived: false, memoryEnabled: false, expected: false },
  ] as const)("$membership, archived=$archived, memory=$memoryEnabled: $expected", (facts) => {
    expect(can(actor, { ...facts, kind: "room" as const })).toBe(facts.expected);
  });

  // fails if: the owner of a personal conversation changes a Room memory in it through the server (ADR-0110)
  it("the owner of a personal conversation cannot", () => {
    expect(can(actor, { membership: member, archived: false, memoryEnabled: true, kind: "personal" as const })).toBe(
      false,
    );
  });
});

describe("canEraseMemory", () => {
  const room = { archived: false, memoryEnabled: true, kind: "room" as const };
  // fails if: a member who did not confirm the item deletes it permanently, or the admin or who confirmed it cannot (D3)
  it.each([
    { membership: admin, confirmedBy: "someone else", expected: true },
    { membership: member, confirmedBy: "person", expected: true },
    { membership: member, confirmedBy: "someone else", expected: false },
    { membership: member, confirmedBy: null, expected: false },
    { membership: suspended, confirmedBy: "person", expected: false },
    { membership: null, confirmedBy: "person", expected: false },
  ] as const)("$membership, confirmed by $confirmedBy: $expected", ({ membership, confirmedBy, expected }) => {
    expect(canEraseMemory(actor, { ...room, membership, confirmedBy })).toBe(expected);
  });

  // fails if: an archived Room or one with memory off lets its items change
  it.each([
    { archived: true, memoryEnabled: true },
    { archived: false, memoryEnabled: false },
  ])("an admin of a read-only memory (archived=$archived, memory=$memoryEnabled) cannot", (state) => {
    expect(canEraseMemory(actor, { ...state, kind: "room" as const, membership: admin, confirmedBy: "person" })).toBe(
      false,
    );
  });

  // fails if: the owner of a personal conversation, who confirmed an item, deletes Room memory in it
  it("the owner of a personal conversation cannot", () => {
    const facts = {
      archived: false,
      memoryEnabled: true,
      kind: "personal" as const,
      membership: member,
      confirmedBy: "person",
    };
    expect(canEraseMemory(actor, facts)).toBe(false);
  });
});

describe("canManageRoomMemory", () => {
  // fails if: a member who is not admin, or anyone in an archived Room, turns the memory on or off (D6)
  it.each([
    { membership: admin, archived: false, expected: true },
    { membership: member, archived: false, expected: false },
    { membership: { role: "admin", status: "suspended" }, archived: false, expected: false },
    { membership: null, archived: false, expected: false },
    { membership: admin, archived: true, expected: false },
    { membership: admin, archived: false, kind: "personal" as const, expected: false },
  ] as const)("$membership, archived=$archived, kind=$kind: $expected", (facts) => {
    expect(canManageRoomMemory(actor, { kind: "room" as const, ...facts })).toBe(facts.expected);
  });
});

// fails if: Metis treats Owner reading as participation, includes suspended people, or reads a personal conversation as a Room
it.each([
  { membership: member, workspaceRole: null, kind: "room" as const, expected: true },
  { membership: admin, workspaceRole: null, kind: "room" as const, expected: true },
  { membership: null, workspaceRole: "owner", kind: "room" as const, expected: false },
  { membership: null, workspaceRole: "member", kind: "room" as const, expected: false },
  { membership: suspended, workspaceRole: "owner", kind: "room" as const, expected: false },
  { membership: member, workspaceRole: null, kind: "personal" as const, expected: false },
] as const)("my_rooms: $membership, kind=$kind: $expected", (facts) => {
  expect(canRecallMyRoomMemory(actor, facts)).toBe(facts.expected);
});
