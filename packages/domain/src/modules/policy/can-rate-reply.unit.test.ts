import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canRateReply, canSeeReplyRatings } from "./can-rate-reply.ts";

const actor: AuthContext = { userId: "person", workspaceId: "workspace", role: "member" };

// fails if: an Owner who only reads the Room, a suspended or removed member rates a reply, or archiving blocks a rating
it.each([
  { membership: null, archived: false, expected: false },
  { membership: { role: "member", status: "active" }, archived: false, expected: true },
  { membership: { role: "admin", status: "active" }, archived: false, expected: true },
  { membership: { role: "member", status: "active" }, archived: true, expected: true },
  { membership: { role: "member", status: "suspended" }, archived: false, expected: false },
] as const)(
  "rating a reply with $membership and archived=$archived: $expected",
  ({ membership, archived, expected }) => {
    expect(canRateReply(actor, { membership, archived })).toBe(expected);
  },
);

// fails if: a member sees the counts of an agent's ratings, or an Owner or a Manager does not
it.each([
  { role: "owner", expected: true },
  { role: "manager", expected: true },
  { role: "member", expected: false },
] as const)("the ratings of an agent for a $role: $expected", ({ role, expected }) => {
  expect(canSeeReplyRatings({ ...actor, role })).toBe(expected);
});
