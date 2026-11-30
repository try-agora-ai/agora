import { expect, it } from "vitest";
import type { ApprovalActor } from "./can-decide-approval.ts";
import { canMakeApprovalRule, canRevokeApprovalRule } from "./can-make-approval-rule.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

const ada: ApprovalActor = { type: "user", userId: "ada" };
const atlas: ApprovalActor = { type: "agent", agentId: "atlas" };
const member: RoomAccessFacts & { archived: boolean } = {
  membership: { role: "member", status: "active" },
  archived: false,
};

// fails if: a standing rule is made, or keeps approving, by someone who could not approve the write by hand, for
// someone else's own account, for a request for an account, or in an archived Room (ADR-0119)
it.each<{
  name: string;
  actor: ApprovalActor;
  facts: RoomAccessFacts & { archived: boolean };
  accountOwner: string | null;
  kind: "write" | "account";
  expected: boolean;
}>([
  {
    name: "an active member, shared Tool",
    actor: ada,
    facts: member,
    accountOwner: null,
    kind: "write",
    expected: true,
  },
  {
    name: "the owner of the account, personal Tool",
    actor: ada,
    facts: member,
    accountOwner: "ada",
    kind: "write",
    expected: true,
  },
  {
    name: "someone else's own account",
    actor: ada,
    facts: member,
    accountOwner: "bea",
    kind: "write",
    expected: false,
  },
  {
    name: "a request for an account",
    actor: ada,
    facts: member,
    accountOwner: "ada",
    kind: "account",
    expected: false,
  },
  {
    name: "a suspended member",
    actor: ada,
    facts: { membership: { role: "admin", status: "suspended" }, archived: false },
    accountOwner: null,
    kind: "write",
    expected: false,
  },
  {
    name: "an Owner who only reads the Room",
    actor: ada,
    facts: { membership: null, archived: false },
    accountOwner: null,
    kind: "write",
    expected: false,
  },
  {
    name: "an archived Room",
    actor: ada,
    facts: { ...member, archived: true },
    accountOwner: null,
    kind: "write",
    expected: false,
  },
  { name: "an agent", actor: atlas, facts: member, accountOwner: null, kind: "write", expected: false },
])("make an approval rule, $name: $expected", ({ actor, facts, accountOwner, kind, expected }) => {
  expect(canMakeApprovalRule(actor, facts, { accountOwner, kind })).toBe(expected);
});

// fails if: a standing rule is made for, or approves, a sensitive operation, which asks a person every time (ADR-0168)
it.each([
  { sensitive: true, expected: false },
  { sensitive: false, expected: true },
])("make an approval rule for an operation, sensitive $sensitive: $expected", ({ sensitive, expected }) => {
  expect(canMakeApprovalRule(ada, member, { accountOwner: null, kind: "write", sensitive })).toBe(expected);
});

// fails if: a rule is revoked by someone other than who made it or an Owner (ADR-0119)
it.each<{ name: string; person: { userId: string; role: "owner" | "manager" | "member" }; expected: boolean }>([
  { name: "who made it", person: { userId: "ada", role: "member" }, expected: true },
  { name: "an Owner", person: { userId: "olga", role: "owner" }, expected: true },
  { name: "a Manager who did not make it", person: { userId: "mia", role: "manager" }, expected: false },
  { name: "another member", person: { userId: "bea", role: "member" }, expected: false },
])("revoke an approval rule, $name: $expected", ({ person, expected }) => {
  expect(canRevokeApprovalRule(person, { createdBy: "ada" })).toBe(expected);
});
