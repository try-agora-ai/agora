import { expect, it } from "vitest";
import { type ApprovalActor, canDecideApproval } from "./can-decide-approval.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

const ada: ApprovalActor = { type: "user", userId: "ada" };
const atlas: ApprovalActor = { type: "agent", agentId: "atlas" };
const active = (role: "admin" | "member"): RoomAccessFacts => ({ membership: { role, status: "active" } });

// fails if: someone other than an active member of the Room approves or declines a write of a Tool, or an agent does
// (#386, P9 of epic #4)
it.each<{ name: string; actor: ApprovalActor; facts: RoomAccessFacts; expected: boolean }>([
  { name: "an active member", actor: ada, facts: active("member"), expected: true },
  { name: "an active admin", actor: ada, facts: active("admin"), expected: true },
  {
    name: "a suspended member (#304)",
    actor: ada,
    facts: { membership: { role: "admin", status: "suspended" } },
    expected: false,
  },
  { name: "an Owner who only reads the Room", actor: ada, facts: { membership: null }, expected: false },
  { name: "an agent, whatever the facts", actor: atlas, facts: active("admin"), expected: false },
])("decide an approval, $name: $expected", ({ actor, facts, expected }) => {
  expect(canDecideApproval(actor, facts)).toBe(expected);
});

// fails if: anyone but the owner of the account decides a write with a person's own account, or the owner is refused
// theirs, or a shared Tool's write stops being anyone's in the Room (#625, D2, ADR-0078)
it.each<{ name: string; actor: ApprovalActor; accountOwner: string | null; expected: boolean }>([
  { name: "the owner of the account", actor: ada, accountOwner: "ada", expected: true },
  { name: "another active member", actor: ada, accountOwner: "bea", expected: false },
  { name: "anyone active, on a shared Tool", actor: ada, accountOwner: null, expected: true },
  { name: "an agent, even as the owner's", actor: atlas, accountOwner: "ada", expected: false },
])("decide a personal write, $name: $expected", ({ actor, accountOwner, expected }) => {
  expect(canDecideApproval(actor, active("member"), { accountOwner })).toBe(expected);
});

// fails if: a request for the requester's own account is approved by hand, by them or anyone, is not approved by their
// connecting it, cannot be dismissed by them or can by another member, or a write is approved by a connection (#626)
it.each<{
  name: string;
  kind: "write" | "account";
  decision: "approve" | "decline";
  byConnection: boolean;
  accountOwner: string;
  expected: boolean;
}>([
  {
    name: "an account request approved by hand by its requester",
    kind: "account",
    decision: "approve",
    byConnection: false,
    accountOwner: "ada",
    expected: false,
  },
  {
    name: "an account request approved by its requester's connection",
    kind: "account",
    decision: "approve",
    byConnection: true,
    accountOwner: "ada",
    expected: true,
  },
  {
    name: "an account request dismissed by its requester",
    kind: "account",
    decision: "decline",
    byConnection: false,
    accountOwner: "ada",
    expected: true,
  },
  {
    name: "an account request dismissed by another member",
    kind: "account",
    decision: "decline",
    byConnection: false,
    accountOwner: "bea",
    expected: false,
  },
  {
    name: "an account request approved by another's connection",
    kind: "account",
    decision: "approve",
    byConnection: true,
    accountOwner: "bea",
    expected: false,
  },
  {
    name: "a write approved by a connection",
    kind: "write",
    decision: "approve",
    byConnection: true,
    accountOwner: "ada",
    expected: false,
  },
  {
    name: "a personal write approved by hand by its owner",
    kind: "write",
    decision: "approve",
    byConnection: false,
    accountOwner: "ada",
    expected: true,
  },
])("$name: $expected", ({ kind, decision, byConnection, accountOwner, expected }) => {
  expect(canDecideApproval(ada, active("member"), { accountOwner, kind, decision, byConnection })).toBe(expected);
});
