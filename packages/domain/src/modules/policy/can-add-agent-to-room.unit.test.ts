import { expect, it } from "vitest";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import { type AddAgentDecision, canAddAgentToRoom } from "./can-add-agent-to-room.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";
import { missingCollections } from "./missing-collections.ts";

// #754 (ADR-0082): an agent brings into the Room the Collections it knows.

const admin: AuthContext = { userId: "u0", workspaceId: "w1", role: "member" };
const asAdmin: RoomAccessFacts = { membership: { role: "admin", status: "active" } };
const SALES = "c1";
const DOCS = "c2";
const member = (userId: string, role: WorkspaceRole | null, granted: string[] = []) => ({
  userId,
  role,
  grantedCollectionIds: granted,
});

// fails if: someone other than an active admin adds the agent, or one whose new Collections a member does not read is
// let in, or the refusal does not say who lacks them
it.each<{
  name: string;
  facts: RoomAccessFacts;
  added: string[];
  members: Array<ReturnType<typeof member>>;
  expected: AddAgentDecision;
}>([
  {
    name: "an admin, new Collections everyone reads",
    facts: asAdmin,
    added: [SALES],
    members: [member("u1", "owner"), member("u2", "member", [SALES])],
    expected: { allowed: true },
  },
  {
    name: "an admin, nothing new",
    facts: asAdmin,
    added: [],
    members: [member("u1", "member")],
    expected: { allowed: true },
  },
  {
    name: "an admin, a member lacking one",
    facts: asAdmin,
    added: [SALES, DOCS],
    members: [member("u1", "member", [SALES]), member("u2", "owner")],
    expected: { allowed: false, reason: "members_without_access", userIds: ["u1"] },
  },
  {
    name: "an admin, a person who left the workspace",
    facts: asAdmin,
    added: [SALES],
    members: [member("u3", null, [SALES])],
    expected: { allowed: false, reason: "members_without_access", userIds: ["u3"] },
  },
  {
    name: "a member of the Room",
    facts: { membership: { role: "member", status: "active" } },
    added: [],
    members: [],
    expected: { allowed: false, reason: "not_room_admin" },
  },
  {
    name: "a suspended admin",
    facts: { membership: { role: "admin", status: "suspended" } },
    added: [],
    members: [],
    expected: { allowed: false, reason: "not_room_admin" },
  },
  {
    name: "not in the Room",
    facts: { membership: null },
    added: [],
    members: [],
    expected: { allowed: false, reason: "not_room_admin" },
  },
])("$name", ({ facts, added, members, expected }) => {
  expect(canAddAgentToRoom(admin, facts, { newCollectionIds: added }, { activeMembers: members })).toEqual(expected);
});

// fails if: an entry is accepted that leaves an active member unable to read a Collection the agent brings, for any
// mix of roles and grants
it("after any accepted entry, every active member reads every Collection the agent brings", () => {
  const roles: Array<WorkspaceRole | null> = ["owner", "member", null];
  const grants = [[], [SALES], [DOCS], [SALES, DOCS]];
  const people = roles.flatMap((role) => grants.map((granted) => ({ role, granted })));
  const brought = [[], [SALES], [DOCS], [SALES, DOCS]];
  let accepted = 0;
  for (const added of brought) {
    for (const first of people) {
      for (const second of people) {
        const activeMembers = [member("u1", first.role, first.granted), member("u2", second.role, second.granted)];
        const decision = canAddAgentToRoom(admin, asAdmin, { newCollectionIds: added }, { activeMembers });
        const everyoneReads = activeMembers.every((each) => missingCollections(each, added).length === 0);
        expect(decision.allowed).toBe(everyoneReads);
        if (decision.allowed) accepted += 1;
      }
    }
  }
  // The space holds accepted and refused entries alike: the property was not checked on refusals alone. Of the 12
  // people, all read nothing new, 6 read one Collection (4 Owners, 2 members granted it), 5 read both: 12² + 6² + 6² + 5².
  expect(accepted).toBe(241);
});
