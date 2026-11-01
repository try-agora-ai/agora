import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canRewriteDraft } from "./can-rewrite-draft.ts";

// #709 (d): who may ask the model to rewrite a draft of the Room is who may post in it, while the Room is not archived.

const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const member: AuthContext = { userId: "u2", workspaceId: "w1", role: "member" };
const active = { role: "member" as const, status: "active" as const };

// fails if: someone who cannot write in the Room has a draft of it rewritten, or a member who can is refused
it.each([
  { name: "an active member of a Room", actor: member, membership: active, archived: false, expected: true },
  {
    name: "an active admin",
    actor: member,
    membership: { role: "admin" as const, status: "active" as const },
    archived: false,
    expected: true,
  },
  { name: "an active member of an archived Room", actor: member, membership: active, archived: true, expected: false },
  {
    name: "a suspended member",
    actor: member,
    membership: { role: "member" as const, status: "suspended" as const },
    archived: false,
    expected: false,
  },
  {
    name: "a person of the workspace not in the Room",
    actor: member,
    membership: null,
    archived: false,
    expected: false,
  },
  { name: "an Owner who only reads the Room", actor: owner, membership: null, archived: false, expected: false },
])("$name: $expected", ({ actor, membership, archived, expected }) => {
  expect(canRewriteDraft(actor, { membership, archived })).toBe(expected);
});
